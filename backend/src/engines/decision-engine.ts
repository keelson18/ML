import { createHash } from 'node:crypto';
import type { Side, Signal } from '../../../src/lib/types';
import type { TrendSnapshot } from '../../../src/lib/trend';
import { aiReasoningEngine } from './ai-reasoning-engine';
import type { EngineContext, EngineEvidence, EngineResult, IntelligenceEngine } from './contracts';
import { analyzeMarketIntelligence } from './orchestrator';
import { contradictionEngine } from './contradiction-engine';
import { confidenceEngine, type ConfidenceFactor } from './confidence-engine';
import { historicalSimilarityEngine, type HistoricalCase } from './historical-similarity-engine';
import { knowledgeIntelligenceEngine, type KnowledgeNode } from './knowledge-engine';
import { mlIntelligenceEngine, type MLPredictionAnalysis } from './ml-engine';
import { portfolioIntelligenceEngine, type PortfolioEngineContext } from './portfolio-engine';
import { riskIntelligenceEngine, type RiskEngineContext } from './risk-engine';
import { DECISION_ASSUMPTIONS, type DecisionAssumptions } from './decision-assumptions';
import { NO_TRADE_REASONS, type NoTradeReasonCode } from './no-trade-reasons';
import { SMC_CONFIG } from '../../../src/lib/smc';

export type TradeDecisionType = 'BUY' | 'SELL' | 'NO_TRADE';

export interface SMCChartZone {
  id: string;
  kind: 'order_block' | 'fair_value_gap' | 'liquidity_pool' | 'dealing_range';
  configVersion: string;
  direction: 'bullish' | 'bearish' | 'neutral' | 'range';
  timeframe: string;
  startTime: number;
  endTime: number;
  low: number;
  high: number;
  status: string;
}

export interface DecisionEngineContext extends EngineContext {
  assumptions: DecisionAssumptions;
  /** Informational market analysis must not load or imply a simulated account. */
  analysisOnly?: boolean;
  entryZone?: { low: number; high: number };
  tradePlan?: {
    zone: { low: number; high: number };
    thesisInvalidation: number;
    protectiveStop: number;
    trigger: { kind: 'close_above_level' | 'close_below_level'; level: number };
    targets: { price: number }[];
  };
  risk: RiskEngineContext['risk'];
  portfolio: PortfolioEngineContext['portfolio'];
  ml?: {
    prediction?: MLPredictionAnalysis['prediction'];
    featureSnapshot?: Record<string, number>;
    datasetId?: string;
    calibration?: {
      modelVersion: string;
      timeframe: string;
      sampleCount: number;
      brierScore: number;
      measuredAt: string;
    };
  };
  historical?: {
    currentFeatureVector: number[];
    historicalCases: HistoricalCase[];
    minimumSimilarity?: number;
  };
  knowledge?: {
    queryTags: string[];
    knowledgeNodes: KnowledgeNode[];
  };
}

export interface TradeOpportunity {
  direction: 'BUY' | 'SELL';
  status: 'WATCHING' | 'TRIGGERED';
  entryZone: { low: number; high: number };
  entry: number;
  trigger: { kind: 'close_above_level' | 'close_below_level'; level: number };
  triggerConfirmed: boolean;
  thesisInvalidation: number;
  protectiveStop: number;
  targets: { price: number }[];
  grossRiskReward: number;
  netRiskReward?: number;
  blockers: string[];
}

interface TradeDecisionBase {
  opportunity?: TradeOpportunity;
  marketBias: Side;
  noTradeReasonCode?: NoTradeReasonCode;
  stages: {
    setupDetection: { status: 'evaluated' | 'not_evaluated'; reason: string };
    entryConfirmation: { status: 'confirmed' | 'not_confirmed'; reason: string };
    riskApproval: { status: 'approved' | 'rejected' | 'not_applicable'; reasons: string[] };
    finalDecision: { action: 'BUY' | 'SELL' | 'NO_TRADE'; reason: string };
  };
  confidence: number;
  confidencePct: number;
  confidenceBreakdown: {
    factors: ConfidenceFactor[];
    contradictionPenalty: number;
    riskBlocked: boolean;
    dataQualityBlocked: boolean;
    contradictionBlocked: boolean;
  };
  strategy: string;
  supportingEvidence: EngineEvidence[];
  contradictions: string[];
  reasoning: string;
  explanation: string;
  engineVersions: Record<string, string>;
  decisionTrace: {
    marketContext: { trend: string; volatility: string; momentum: string; session: string; regime: string };
    trendSnapshot: TrendSnapshot;
    chartRead: import('./market-context-engine').MarketContextAnalysis['chartRead'];
    aggregateDirection: import('./strategy-engine').StrategyAnalysis['aggregateDirection'];
    detectedPatterns: Array<{ name: string; direction: string; reason: string }>;
    smcZones: SMCChartZone[];
    smcConfigVersion: string;
    selectedStrategy: { id: string; name: string; version: string };
    evaluatedStrategies: Array<{ id: string; name: string; version: string; contributed: boolean; status: 'eligible_and_contributed' | 'eligible_no_setup' | 'ineligible_with_reason' | 'failed_with_diagnostic'; reason: string }>;
    strategyFailures: Array<{ id: string; name: string; reason: string }>;
    directionalSupport: { buy: string[]; sell: string[] };
    countedEvidence: Array<{ id: string; source: string; direction?: string; correlationGroup?: string; score?: number }>;
    higherTimeframe: { available: true; reason: string; alignment: 'aligned' | 'opposed' | 'neutral' } | { available: false; reason: string };
    conflicts: string[];
    gates: Array<{ name: string; passed: boolean; reason: string }>;
    finalAction: { action: TradeDecisionType; reason: string; reasonCode?: NoTradeReasonCode };
    assumptions: DecisionAssumptions;
  };
  timestamp: string;
}

export type TradeDecision = TradeDecisionBase & (
  | { decision: 'NO_TRADE'; entry?: never; entryZone?: never; thesisInvalidation?: never; protectiveStop?: never; invalidation?: never; targets?: never }
  | { decision: 'BUY' | 'SELL'; entry: number; entryZone: { low: number; high: number }; thesisInvalidation: number; protectiveStop: number; invalidation: number; targets: { price: number }[];
      grossRiskReward: number; netRiskReward: number; estimatedRoundTripCostRate: number }
);

const ENGINE_NAME = 'master-decision';
const ENGINE_VERSION = '1.1.0';
export const CONFIDENCE_ACTION_THRESHOLD = DECISION_ASSUMPTIONS.minimumConfidence;

export function confidencePercentage(confidence: number): number {
  return Math.floor(Math.min(1, Math.max(0, confidence)) * 1000 + 0.5) / 10;
}

function directionalEvidence(signals: Signal[]): EngineEvidence[] {
  return signals
    .filter((signal) => signal.side !== 'neutral')
    .map((signal, index) => ({
      id: `${ENGINE_NAME}:signal:${index}`,
      kind: 'calculated',
      source: signal.strategy,
      correlationGroup: 'ohlcv-derived-strategy-signals',
      direction: signal.side === 'buy' ? 'bullish' : 'bearish',
      score: signal.confidence,
      explanation: signal.reason,
    }));
}

function structuralPlan(context: DecisionEngineContext, market: ReturnType<typeof analyzeMarketIntelligence>, direction: 'buy' | 'sell') {
  const latest = context.candles.at(-1);
  const latestClose = latest?.close;
  const currentAtr = market.context.result.atr;
  if (!latest || !Number.isFinite(latestClose) || latestClose! <= 0
    || !Number.isFinite(currentAtr) || !currentAtr || currentAtr <= 0
    || context.candleClosure !== 'verified_closed') return undefined;

  // A directional setup should be planned before its trigger fires. This lets the
  // scanner publish a WATCHING opportunity instead of hiding every untriggered setup.
  const zone = context.entryZone && Number.isFinite(context.entryZone.low)
    && Number.isFinite(context.entryZone.high) && context.entryZone.low > 0
    && context.entryZone.high >= context.entryZone.low
    ? context.entryZone
    : direction === 'buy'
      ? { low: latestClose! - currentAtr * 0.15, high: latestClose! }
      : { low: latestClose!, high: latestClose! + currentAtr * 0.15 };
  const entry = direction === 'buy' ? zone.high : zone.low;
  const structure = market.structure.result;
  const thesisSwing = direction === 'buy'
    ? structure.lows.filter((point) => point.value < entry).sort((a, b) => b.value - a.value)[0]?.value
    : structure.highs.filter((point) => point.value > entry).sort((a, b) => a.value - b.value)[0]?.value;
  // ATR is a bounded fallback when the structure engine has not confirmed a swing.
  const thesisInvalidation = thesisSwing ?? (direction === 'buy' ? entry - currentAtr : entry + currentAtr);
  const protectiveStop = direction === 'buy'
    ? thesisInvalidation - currentAtr * 0.1
    : thesisInvalidation + currentAtr * 0.1;
  const swingTarget = direction === 'buy'
    ? structure.highs.filter((point) => point.value > entry).sort((a, b) => a.value - b.value)[0]?.value
    : structure.lows.filter((point) => point.value < entry).sort((a, b) => b.value - a.value)[0]?.value;
  const liquidityTarget = direction === 'buy'
    ? market.liquidity.result.zones.filter((item) => item.status === 'confirmed' && item.type === 'above_highs' && item.price > entry)
      .sort((a, b) => a.price - b.price)[0]?.price
    : market.liquidity.result.zones.filter((item) => item.status === 'confirmed' && item.type === 'below_lows' && item.price < entry)
      .sort((a, b) => b.price - a.price)[0]?.price;
  const risk = Math.abs(entry - protectiveStop);
  if (!Number.isFinite(risk) || risk <= 0 || protectiveStop <= 0) return undefined;
  const minimumRiskReward = Math.max(context.risk.limits.minRiskReward, context.assumptions.minimumRiskReward);
  const executionCosts = context.assumptions.executionCosts;
  const estimatedRoundTripCostRate = executionCosts
    ? executionCosts.feeRatePerSide * 2 + executionCosts.spreadRateRoundTrip + executionCosts.slippageRatePerSide * 2
    : 0;
  const estimatedCostPerUnit = entry * estimatedRoundTripCostRate;
  // Prefer a real opposing swing/liquidity pool. If none exists, use a transparent
  // R-multiple objective that leaves enough room to meet the NET R:R after costs.
  const fallbackReward = risk * minimumRiskReward + estimatedCostPerUnit * (minimumRiskReward + 1) + Math.max(entry * 1e-8, 1e-10);
  const target = liquidityTarget ?? swingTarget
    ?? (direction === 'buy' ? entry + fallbackReward : entry - fallbackReward);
  if (!Number.isFinite(target) || (direction === 'buy' ? target <= entry : target >= entry)) return undefined;

  const priorCandles = context.candles.slice(-6, -1);
  if (priorCandles.length < 3) return undefined;
  const rangeTrigger = direction === 'buy'
    ? Math.max(...priorCandles.map((candle) => candle.high))
    : Math.min(...priorCandles.map((candle) => candle.low));
  const breakout = structure.lastBreakout;
  const breakoutMatches = breakout?.lifecycle === 'confirmed_break' && Number.isFinite(breakout.level)
    && (direction === 'buy' ? breakout.level < latestClose! : breakout.level > latestClose!);
  const triggerLevel = breakoutMatches ? breakout!.level : rangeTrigger;
  const triggerKind = direction === 'buy' ? 'close_above_level' as const : 'close_below_level' as const;
  return {
    zone, thesisInvalidation, protectiveStop,
    trigger: { kind: triggerKind, level: triggerLevel },
    targets: [{ price: target }],
  };
}

export const masterDecisionEngine: IntelligenceEngine<TradeDecision> & {
  analyze(context: DecisionEngineContext): EngineResult<TradeDecision>;
} = {
  name: ENGINE_NAME,
  version: ENGINE_VERSION,

  analyze(context: DecisionEngineContext): EngineResult<TradeDecision> {
    const assumptions = context.assumptions;
    const startedAt = performance.now();
    const market = analyzeMarketIntelligence(context);
    const risk = riskIntelligenceEngine.analyze(context);
    const portfolio = portfolioIntelligenceEngine.analyze(context);
    const ml = context.ml ? mlIntelligenceEngine.analyze({ ...context, ...context.ml }) : undefined;
    const historical = context.historical
      ? historicalSimilarityEngine.analyze({ ...context, ...context.historical })
      : undefined;
    const knowledge = context.knowledge
      ? knowledgeIntelligenceEngine.analyze({ ...context, ...context.knowledge })
      : undefined;
    const signals = market.strategy.result.signals;
    const selectedStrategy = market.strategy.result.selectedStrategy;
    // Every strategy output that passed timeframe/data and trend/regime eligibility
    // participates in confluence; the display reference strategy is not an evidence gate.
    const aggregateDirection = market.strategy.result.aggregateDirection;
    const biasScores = { buy: Math.max(0, aggregateDirection.score), sell: Math.max(0, -aggregateDirection.score) };
    const evidence = [
      ...directionalEvidence(signals),
      { id: 'master-decision:aggregate-direction', kind: 'calculated' as const, source: 'aggregate-direction', correlationGroup: 'strategy-confluence', direction: aggregateDirection.direction, score: Math.abs(aggregateDirection.score), explanation: aggregateDirection.reason ?? `Confluence support: ${aggregateDirection.supporting.join(', ') || 'none'}; opposition: ${aggregateDirection.opposing.join(', ') || 'none'}.` },
    ];
    const dataQualityBlocked = market.dataQuality.status !== 'ok'
      || market.dataQuality.result.freshnessStatus !== 'fresh'
      || market.dataQuality.result.candleClosure !== 'verified_closed'
      || market.dataQuality.result.dataState !== 'ready'
      || !market.dataQuality.result.source;
    const strategyExecutionBlocked = market.strategy.result.executionFailures.length > 0;

    const deterministicDirection = aggregateDirection.direction === 'bullish' && biasScores.buy >= 0.2
      ? 'buy' as const
      : aggregateDirection.direction === 'bearish' && biasScores.sell >= 0.2
        ? 'sell' as const
        : 'neutral' as const;
    const mlDirection = ml?.result.usable && ml.result.prediction
      ? ml.result.prediction.prediction === 'up' || ml.result.prediction.prediction === 'BUY'
        ? 'buy' as const
        : ml.result.prediction.prediction === 'down' || ml.result.prediction.prediction === 'SELL'
          ? 'sell' as const
          : 'neutral' as const
      : undefined;

    // Dedicated Contradiction Engine (§23) — actively searches all layers for disagreement.
    const contradictionResult = contradictionEngine.analyze({
      ...context,
      market,
      decisionDirection: deterministicDirection,
      riskApproved: risk.result.accountApproved,
      portfolioApproved: portfolio.result.accountApproved,
      dataQualityBlocked,
      mlDirection,
      mlLineageComplete: ml?.result.usable ? ml.result.lineageComplete : undefined,
      historicalSampleQuality: historical?.result.sampleQuality,
    });
    // Preserve the specific reasons from hard gates. Generic gate messages alone
    // are not sufficient for an auditable decision or a useful explanation.
    const contradictions = [...new Set([
      ...contradictionResult.result.contradictions.map((contradiction) => contradiction.detail),
      ...risk.result.violatedRules,
      ...portfolio.result.violatedRules,
      ...(dataQualityBlocked ? market.dataQuality.result.anomalies : []),
      ...(strategyExecutionBlocked ? market.strategy.result.executionFailures.map((failure) => `${failure.strategy} (${failure.strategyId}) failed: ${failure.message}`) : []),
    ])];

    const hasDirectionalEvidence = aggregateDirection.direction !== 'neutral';
    const hasHighContradiction = contradictionResult.result.blocksDecision;
    const hasMediumContradiction = contradictionResult.result.contradictions.some((item) => item.severity === 'medium');
    const direction = deterministicDirection;
    const optionalEvidence = [
      ...(ml?.result.usable ? ml.evidence : []),
      ...(historical?.evidence ?? []),
      ...(knowledge?.evidence ?? []),
    ];
    const reasoning = aiReasoningEngine.analyze({
      ...context,
      evidence: [...evidence, ...optionalEvidence],
      contradictions,
    });

    // Dedicated Confidence Engine (§22) — multi-factor confidence that never overrides hard risk.
    const confidenceResult = confidenceEngine.analyze({
      ...context,
      market,
      evidence: [...evidence, ...optionalEvidence, ...contradictionResult.evidence],
      contradictions: contradictionResult.result.contradictions,
      riskApproved: risk.result.accountApproved,
      portfolioApproved: portfolio.result.accountApproved,
      riskApplicable: context.analysisOnly !== true,
      dataQualityBlocked,
      decisionDirection: direction,
      historicalSampleQuality: historical?.result.sampleQuality,
      modelProbability: ml?.result.usable ? ml.confidence : undefined,
      modelCalibrated: ml?.result.calibrated,
    });
    const htfAlignment = market.context.result.trend.higherTimeframe.status === 'available' ? market.context.result.trend.higherTimeframe.alignmentWithPrimary : undefined;
    const htfContexts = (market.context.result.trend.multiTimeframe ?? []).filter((item) => item.status === 'available');
    // Higher-timeframe context adjusts confidence; it is not a universal hard gate.
    const hasHigherTimeframeConflict = htfAlignment === 'opposed';
    const hardConfidenceFloor = confidenceResult.result.riskBlocked || confidenceResult.result.dataQualityBlocked || confidenceResult.result.contradictionBlocked;
    const htfAdjustment = hardConfidenceFloor ? 0 : htfAlignment === 'aligned' ? 0.1 : htfAlignment === 'opposed' ? -0.1 : 0;
    const confidence = Math.max(0, Math.min(1, confidenceResult.result.overall + htfAdjustment));
    const strategyName = selectedStrategy.name;
    const riskApprovalReasons = [...new Set([...risk.result.violatedRules, ...portfolio.result.violatedRules])];
    const setupEvaluated = hasDirectionalEvidence;
    const suppliedPlan = context.tradePlan ?? (direction === 'buy' || direction === 'sell' ? structuralPlan(context, market, direction) : undefined);
    const validPlan = Boolean(suppliedPlan
      && Number.isFinite(suppliedPlan.zone.low) && Number.isFinite(suppliedPlan.zone.high)
      && suppliedPlan.zone.low > 0 && suppliedPlan.zone.high >= suppliedPlan.zone.low
      && Number.isFinite(suppliedPlan.thesisInvalidation) && suppliedPlan.thesisInvalidation > 0
      && Number.isFinite(suppliedPlan.protectiveStop) && suppliedPlan.protectiveStop > 0
      && Number.isFinite(suppliedPlan.trigger.level) && suppliedPlan.trigger.level > 0
      && suppliedPlan.targets.length > 0 && suppliedPlan.targets.every((target) => Number.isFinite(target.price) && target.price > 0)
      && (direction === 'buy' ? suppliedPlan.trigger.kind === 'close_above_level'
        && suppliedPlan.thesisInvalidation < suppliedPlan.zone.high && suppliedPlan.protectiveStop < suppliedPlan.thesisInvalidation
        && suppliedPlan.targets.every((target) => target.price > suppliedPlan.zone.high)
        : direction === 'sell' ? suppliedPlan.trigger.kind === 'close_below_level'
          && suppliedPlan.thesisInvalidation > suppliedPlan.zone.low && suppliedPlan.protectiveStop > suppliedPlan.thesisInvalidation
          && suppliedPlan.targets.every((target) => target.price < suppliedPlan.zone.low) : false));
    const latestClose = context.candles.at(-1)?.close;
    const triggerConfirmed = Boolean(validPlan && suppliedPlan && Number.isFinite(latestClose)
      && (suppliedPlan.trigger.kind === 'close_above_level' ? latestClose! > suppliedPlan.trigger.level : latestClose! < suppliedPlan.trigger.level));
    const planEntry = suppliedPlan ? direction === 'sell' ? suppliedPlan.zone.low : suppliedPlan.zone.high : undefined;
    const planRisk = suppliedPlan && planEntry !== undefined ? Math.abs(planEntry - suppliedPlan.protectiveStop) : 0;
    const planReward = suppliedPlan && planEntry !== undefined
      ? suppliedPlan.targets.map((target) => direction === 'buy' ? target.price - planEntry : planEntry - target.price).filter((value) => value > 0)
      : [];
    const executionCosts = assumptions.executionCosts;
    const costAssumptionsAvailable = Boolean(executionCosts
      && [executionCosts.feeRatePerSide, executionCosts.spreadRateRoundTrip, executionCosts.slippageRatePerSide]
        .every((rate) => Number.isFinite(rate) && rate >= 0 && rate < 1));
    const estimatedRoundTripCostRate = costAssumptionsAvailable && executionCosts
      ? executionCosts.feeRatePerSide * 2 + executionCosts.spreadRateRoundTrip + executionCosts.slippageRatePerSide * 2
      : undefined;
    const estimatedCostPerUnit = estimatedRoundTripCostRate !== undefined && planEntry !== undefined ? planEntry * estimatedRoundTripCostRate : undefined;
    const grossRiskReward = planRisk > 0 && planReward.length ? Math.min(...planReward.map((reward) => reward / planRisk)) : undefined;
    const netRiskReward = planRisk > 0 && estimatedCostPerUnit !== undefined && planReward.length
      ? Math.min(...planReward.map((reward) => (reward - estimatedCostPerUnit) / (planRisk + estimatedCostPerUnit))) : undefined;
    const acceptableRiskReward = netRiskReward !== undefined && netRiskReward >= assumptions.minimumRiskReward;
    // An approved ML forecast is not enough on its own: its direction must agree with
    // the strategy ensemble and its calibrated expected move must exceed the full
    // round-trip execution cost. expected_move_pct is signed in BUY-return space.
    const mlPrediction = ml?.result.usable ? ml.result.prediction : undefined;
    const mlDirectionMatches = !mlPrediction
      || (direction === 'buy' && mlPrediction.prediction === 'BUY')
      || (direction === 'sell' && mlPrediction.prediction === 'SELL');
    const mlExpectedMovePct = mlPrediction?.expected_move_pct;
    const mlDirectionalExpectedMovePct = mlPrediction && typeof mlExpectedMovePct === 'number'
      ? direction === 'buy' ? mlExpectedMovePct : -mlExpectedMovePct
      : undefined;
    const mlExpectedNetMovePct = mlDirectionalExpectedMovePct !== undefined && estimatedRoundTripCostRate !== undefined
      ? mlDirectionalExpectedMovePct - estimatedRoundTripCostRate * 100
      : undefined;
    const mlEdgeRequired = Boolean(mlPrediction);
    const mlEdgePassed = !mlEdgeRequired || Boolean(
      mlDirectionMatches
      && mlPrediction?.expected_move_calibrated === true
      && mlExpectedNetMovePct !== undefined
      && Number.isFinite(mlExpectedNetMovePct)
      && mlExpectedNetMovePct > 0,
    );
    const mlEdgeReason = !mlEdgeRequired
      ? 'No approved, lineage-matched ML prediction is available; deterministic evidence remains responsible for this decision.'
      : !mlDirectionMatches
        ? `Approved ML direction (${mlPrediction?.prediction}) conflicts with the strategy direction (${direction.toUpperCase()}).`
        : mlExpectedNetMovePct === undefined
          ? 'Approved ML prediction has no calibrated expected move; it cannot justify an entry.'
          : mlExpectedNetMovePct <= 0
            ? `Calibrated expected favorable move (${mlDirectionalExpectedMovePct?.toFixed(3)}%) does not exceed estimated round-trip costs (${((estimatedRoundTripCostRate ?? 0) * 100).toFixed(3)}%).`
            : `Calibrated expected favorable move leaves ${mlExpectedNetMovePct.toFixed(3)}% after estimated round-trip costs.`;
    const entryConfirmed = validPlan && acceptableRiskReward && triggerConfirmed
      && context.candleClosure === 'verified_closed' && mlEdgePassed;
    const setupReason = setupEvaluated ? `Eligible strategies produced ${direction} directional evidence; every eligible contribution is included in the trace.` : 'No trend/regime-eligible strategy produced directional setup evidence.';
    const confirmationReason = !validPlan ? 'A complete entry zone, trigger, thesis invalidation, protective stop, and target plan is required.'
      : !costAssumptionsAvailable ? 'Configured fee, spread, and slippage assumptions are required to evaluate net risk/reward.'
        : !acceptableRiskReward ? `Net risk/reward ${netRiskReward?.toFixed(2) ?? 'n/a'} does not meet the ${assumptions.minimumRiskReward} minimum.`
        : !triggerConfirmed ? 'The latest candle has not closed through the supplied entry trigger.'
          : context.candleClosure !== 'verified_closed' ? 'The latest candle is not verified closed.'
            : 'A completed candle confirmed the entry trigger and the plan has valid structural levels and risk/reward.';
    const accountRiskApproved = risk.result.accountApproved && portfolio.result.accountApproved;
    const proposalRiskApproved = risk.result.approved && portfolio.result.approved;
    // Higher-timeframe disagreement and missing optional frames are context, not
    // universal vetoes. A high-severity contradiction, bad data, or risk failure
    // remains a hard stop.
    const hardRejected = dataQualityBlocked || !accountRiskApproved || !proposalRiskApproved || hasHighContradiction;
    const directionForAction = direction === 'buy' ? 'BUY' : direction === 'sell' ? 'SELL' : undefined;
    const decision: TradeDecisionType = !hasDirectionalEvidence || hardRejected ? 'NO_TRADE'
      : entryConfirmed && confidence >= assumptions.minimumConfidence && proposalRiskApproved ? directionForAction ?? 'NO_TRADE'
        : 'NO_TRADE';
    const finalReason = decision === 'BUY' || decision === 'SELL'
      ? `${decision} recommendation: a directional setup, closed-candle trigger, structural invalidation, protective stop, targets, risk checks and confidence threshold passed.`
      : dataQualityBlocked ? 'No trade: market data quality is blocked.'
        : hasHighContradiction ? 'No trade: a high-severity contradiction blocks the decision.'
          : !accountRiskApproved || !proposalRiskApproved ? `No trade: risk approval rejected. ${riskApprovalReasons.join(' ')}`
            : !hasDirectionalEvidence
              ? strategyExecutionBlocked
                ? `No trade: no detector produced directional evidence; ${market.strategy.result.executionFailures.map((failure) => `${failure.strategy}: ${failure.message}`).join(' ')}`
                : (market.context.result.trend.direction === 'neutral' || market.context.result.trend.direction === 'unknown'
                  ? 'No trade: no directional bias; strategy confluence and the trend ensemble are neutral.'
                  : 'No trade: directional confluence did not meet its support threshold.')
              : !validPlan ? 'No trade: directional evidence could not produce a valid entry, invalidation, stop and target plan.'
                : !triggerConfirmed ? 'Setup identified: waiting for the entry trigger to confirm on a closed candle.'
                  : !costAssumptionsAvailable ? 'Setup triggered: instrument-specific fee, spread and slippage assumptions are required before publishing an actionable signal.'
                    : !acceptableRiskReward ? `Setup triggered: net risk/reward is below the ${assumptions.minimumRiskReward} minimum.`
                      : !mlEdgePassed ? `Setup blocked by ML cost/direction validation: ${mlEdgeReason}`
                        : !entryConfirmed ? 'Setup identified: entry confirmation is incomplete.'
                        : `No trade: confidence score ${confidencePercentage(confidence)}% is below the ${confidencePercentage(assumptions.minimumConfidence)}% action threshold.`;
    const noTradeReasonCode: NoTradeReasonCode | undefined = decision !== 'NO_TRADE' ? undefined
      : dataQualityBlocked ? NO_TRADE_REASONS.DATA_QUALITY_BLOCKED
        : hasHighContradiction ? NO_TRADE_REASONS.HIGH_SEVERITY_CONTRADICTION
          : !accountRiskApproved || !proposalRiskApproved ? NO_TRADE_REASONS.RISK_REJECTED
            : !hasDirectionalEvidence ? (strategyExecutionBlocked ? NO_TRADE_REASONS.STRATEGY_DETECTOR_FAILED : NO_TRADE_REASONS.NO_DIRECTIONAL_EVIDENCE)
              : !validPlan ? NO_TRADE_REASONS.NO_STRUCTURAL_PLAN
                : !triggerConfirmed ? NO_TRADE_REASONS.ENTRY_TRIGGER_NOT_CONFIRMED
                  : !costAssumptionsAvailable ? NO_TRADE_REASONS.COST_ASSUMPTIONS_MISSING
                    : !acceptableRiskReward ? NO_TRADE_REASONS.RISK_REWARD_BELOW_MINIMUM
                      : !mlEdgePassed ? NO_TRADE_REASONS.ML_EXPECTED_MOVE_BELOW_COSTS
                        : !entryConfirmed ? NO_TRADE_REASONS.CANDLE_NOT_CONFIRMED
                        : NO_TRADE_REASONS.CONFIDENCE_BELOW_THRESHOLD;
    const opportunityBlockers = [
      ...(!triggerConfirmed ? ['Wait for a closed candle to confirm the entry trigger.'] : []),
      ...(!costAssumptionsAvailable ? ['Instrument-specific fee, spread and slippage assumptions are not configured.'] : []),
      ...(costAssumptionsAvailable && !acceptableRiskReward ? [`Net risk/reward is below ${assumptions.minimumRiskReward} after estimated costs.`] : []),
      ...(!mlEdgePassed ? [mlEdgeReason] : []),
      ...(confidence < assumptions.minimumConfidence ? [`Confidence ${confidencePercentage(confidence)}% is below the ${confidencePercentage(assumptions.minimumConfidence)}% action threshold.`] : []),
      ...(hasHighContradiction ? ['A high-severity contradiction blocks publication.'] : []),
      ...(hasMediumContradiction ? ['Conflicting contextual evidence reduces confidence; it does not automatically veto this setup.'] : []),
      ...(hasHigherTimeframeConflict ? ['Higher-timeframe direction opposes this setup; confidence has been reduced.'] : []),
      ...(htfContexts.length === 0 ? ['Higher-timeframe context is unavailable; this setup is based on the analyzed timeframe only.'] : []),
      ...(dataQualityBlocked ? ['Market data quality is not verified.'] : []),
      ...(!accountRiskApproved || !proposalRiskApproved ? ['Risk approval failed.'] : []),
    ];
    const opportunity: TradeOpportunity | undefined = validPlan && suppliedPlan && planEntry !== undefined
      ? {
          direction: direction === 'buy' ? 'BUY' : 'SELL',
          status: triggerConfirmed ? 'TRIGGERED' : 'WATCHING',
          entryZone: suppliedPlan.zone,
          entry: planEntry,
          trigger: suppliedPlan.trigger,
          triggerConfirmed,
          thesisInvalidation: suppliedPlan.thesisInvalidation,
          protectiveStop: suppliedPlan.protectiveStop,
          targets: suppliedPlan.targets.map(({ price }) => ({ price })),
          grossRiskReward: grossRiskReward ?? 0,
          ...(netRiskReward !== undefined ? { netRiskReward } : {}),
          blockers: opportunityBlockers,
        }
      : undefined;
    const explanation = `${finalReason}${contradictions.length ? ` ${contradictions.join(' ')}` : ''}`;
    const chartEndTime = context.candles.at(-1)?.time ?? 0;
    const smcZones: SMCChartZone[] = [
      ...market.liquidity.result.orderBlocks.map((item): SMCChartZone => ({ id: item.id, kind: 'order_block', configVersion: item.configVersion, direction: item.type,
        timeframe: item.timeframe ?? context.timeframe, startTime: item.createdAt, endTime: chartEndTime, low: item.low, high: item.high, status: item.lifecycle })),
      ...market.liquidity.result.fairValueGaps.map((item): SMCChartZone => ({ id: item.id, kind: 'fair_value_gap', configVersion: item.configVersion, direction: item.type,
        timeframe: item.timeframe ?? context.timeframe, startTime: item.createdAt, endTime: chartEndTime, low: item.bottom, high: item.top, status: item.lifecycle })),
      ...market.liquidity.result.zones.map((item): SMCChartZone => ({ id: item.id, kind: 'liquidity_pool', configVersion: item.configVersion, direction: 'neutral',
        timeframe: item.timeframe ?? context.timeframe, startTime: item.createdAt, endTime: chartEndTime, low: item.low, high: item.high, status: item.status })),
      ...(market.liquidity.result.dealingRange ? [{ id: market.liquidity.result.dealingRange.id, kind: 'dealing_range' as const,
        configVersion: market.liquidity.result.dealingRange.configVersion,
        direction: market.liquidity.result.dealingRange.direction, timeframe: market.liquidity.result.dealingRange.timeframe ?? context.timeframe,
        startTime: market.liquidity.result.dealingRange.createdAt, endTime: chartEndTime, low: market.liquidity.result.dealingRange.low,
        high: market.liquidity.result.dealingRange.high, status: market.liquidity.result.dealingRange.type }] : []),
      ...(market.liquidity.result.higherTimeframePois.status === 'available' ? market.liquidity.result.higherTimeframePois.items
        .filter((item) => item.relationToPrice !== 'distant')
        .map((item): SMCChartZone => ({ id: item.id, kind: item.kind === 'liquidity' ? 'liquidity_pool' : item.kind, configVersion: item.configVersion, direction: item.direction,
          timeframe: item.timeframe, startTime: item.startTime, endTime: chartEndTime, low: item.low, high: item.high, status: item.status })) : []),
    ].filter((zone) => Number.isFinite(zone.startTime) && Number.isFinite(zone.endTime) && zone.startTime < zone.endTime
      && Number.isFinite(zone.low) && Number.isFinite(zone.high) && zone.low > 0 && zone.high >= zone.low)
      .sort((left, right) => right.startTime - left.startTime).slice(0, 18);

    const decisionTrace: TradeDecision['decisionTrace'] = {
      marketContext: {
        trend: market.context.result.trendState,
        volatility: market.context.result.volatilityState,
        momentum: market.context.result.momentumState,
        session: market.context.result.sessionContext,
        regime: market.regime.result.regime,
      },
      trendSnapshot: market.context.result.trend,
      chartRead: market.context.result.chartRead,
      aggregateDirection,
      detectedPatterns: market.patterns.result.patterns.map((pattern) => ({ name: pattern.strategy, direction: pattern.side, reason: pattern.reason })),
      smcZones,
      smcConfigVersion: SMC_CONFIG.version,
      selectedStrategy: { id: selectedStrategy.id, name: selectedStrategy.name, version: selectedStrategy.version },
      evaluatedStrategies: market.strategy.result.evaluatedStrategies,
      strategyFailures: market.strategy.result.executionFailures.map((failure) => ({ id: failure.strategyId, name: failure.strategy, reason: failure.message })),
      directionalSupport: {
        buy: signals.filter((signal) => signal.side === 'buy').map((signal) => `${signal.strategy}: ${signal.reason}`),
        sell: signals.filter((signal) => signal.side === 'sell').map((signal) => `${signal.strategy}: ${signal.reason}`),
      },
      countedEvidence: evidence.map(({ id, source, direction: evidenceDirection, correlationGroup, score }) => ({ id, source, direction: evidenceDirection, correlationGroup, score })),
      higherTimeframe: market.context.result.trend.higherTimeframe.status === 'available'
        ? { available: true, alignment: market.context.result.trend.higherTimeframe.alignmentWithPrimary, reason: `Higher timeframe ${market.context.result.trend.higherTimeframe.direction} trend is ${market.context.result.trend.higherTimeframe.alignmentWithPrimary}. It adjusts confidence only.` }
        : { available: false, reason: market.context.result.trend.higherTimeframe.reason },
      conflicts: contradictions,
      gates: [
        { name: 'directional_confluence', passed: hasDirectionalEvidence, reason: `${aggregateDirection.direction} score ${aggregateDirection.score.toFixed(3)}; supporting strategies: ${aggregateDirection.supporting.join(', ') || 'none'}; opposing strategies: ${aggregateDirection.opposing.join(', ') || 'none'}; trend carry: ${aggregateDirection.trendCarry}.` },
        { name: 'higher_timeframe_context', passed: true, reason: htfContexts.length
          ? hasHigherTimeframeConflict ? `Higher-timeframe opposition (${htfContexts.filter((item) => item.alignmentWithPrimary === 'opposed').map((item) => item.timeframe).join(', ')}) reduces confidence; it is not an automatic veto.`
            : `${htfContexts.map((item) => `${item.timeframe}:${item.alignmentWithPrimary}`).join(', ')}; HTF alignment adjusts confidence by ${htfAdjustment > 0 ? '+' : ''}${htfAdjustment.toFixed(1)}.`
          : 'No completed higher-timeframe series supplied; the setup is evaluated from available closed-candle evidence with no HTF bonus.' },
        { name: 'data_quality', passed: !dataQualityBlocked, reason: dataQualityBlocked ? market.dataQuality.result.anomalies.join(' ') || 'Data quality requirements failed.' : 'Closed-candle data quality checks passed.' },
        { name: 'strategy_execution', passed: !strategyExecutionBlocked || hasDirectionalEvidence, reason: strategyExecutionBlocked ? `${market.strategy.result.executionFailures.length} detector failure(s) were skipped; valid evidence from remaining strategies is still evaluated.` : 'Strategy detectors completed without errors.' },
        { name: 'structural_plan', passed: validPlan, reason: !validPlan
          ? 'A complete entry zone, trigger, thesis invalidation, protective stop and target plan could not be derived.'
          : !costAssumptionsAvailable ? 'A complete setup plan exists; verified fee, spread and slippage assumptions are still needed before publishing an actionable signal.'
            : !acceptableRiskReward ? `A complete setup plan exists, but net risk/reward after costs is below the configured ${assumptions.minimumRiskReward} minimum.`
              : 'Entry zone, trigger, thesis invalidation, protective stop and targets are available.' },
        { name: 'ml_expected_move', passed: mlEdgePassed, reason: mlEdgeReason },
        { name: 'candle_confirmation', passed: context.candleClosure === 'verified_closed', reason: context.candleClosure === 'verified_closed' ? 'Latest analyzed candle is verified closed.' : 'Latest analyzed candle is not verified closed.' },
        { name: 'risk', passed: accountRiskApproved && proposalRiskApproved, reason: riskApprovalReasons.join(' ') || (context.analysisOnly ? 'Account execution risk is not applicable to informational analysis.' : 'Risk checks passed.') },
        { name: 'confidence', passed: confidence >= assumptions.minimumConfidence, reason: `Score ${confidencePercentage(confidence)}%; action threshold ${confidencePercentage(assumptions.minimumConfidence)}%.` },
        { name: 'conflicts', passed: !hasHighContradiction, reason: contradictions.join(' ') || 'No high-severity decision-blocking conflicts detected. Medium and low conflicts reduce confidence but do not automatically veto a setup.' },
      ],
      finalAction: { action: decision, reason: finalReason, ...(noTradeReasonCode ? { reasonCode: noTradeReasonCode } : {}) },
      assumptions,
    };
    let entry: number | undefined;
    let invalidation: number | undefined;
    let targets: { price: number }[] | undefined;
    if ((decision === 'BUY' || decision === 'SELL') && validPlan) {
      entry = direction === 'sell' ? suppliedPlan!.zone.low : suppliedPlan!.zone.high;
      invalidation = suppliedPlan!.protectiveStop;
      targets = suppliedPlan!.targets.map(({ price }) => ({ price }));
    }

    const executionCostsVersion = createHash('sha256')
      .update(JSON.stringify(assumptions.executionCosts ?? null)).digest('hex').slice(0, 16);
    const engineVersions: Record<string, string> = {
      'master-decision': ENGINE_VERSION,
      'execution-costs': `execution-costs-v1:${executionCostsVersion}`,
      'data-quality': market.dataQuality.engineVersion,
      'market-context': market.context.engineVersion,
      'trend-config': market.context.result.trend.configVersion,
      'market-structure': market.structure.engineVersion,
      'liquidity-intelligence': market.liquidity.engineVersion,
      'smc-config': SMC_CONFIG.version,
      'indicator-intelligence': market.indicators.engineVersion,
      'pattern-intelligence': market.patterns.engineVersion,
      'market-regime': market.regime.engineVersion,
      'strategy-intelligence': market.strategy.engineVersion,
      'risk-intelligence': risk.engineVersion,
      'portfolio-intelligence': portfolio.engineVersion,
      'contradiction': contradictionResult.engineVersion,
      'confidence': confidenceResult.engineVersion,
      'ai-reasoning': reasoning.engineVersion,
      ...(ml ? { 'ml-intelligence': ml.engineVersion } : {}),
      ...(historical ? { 'historical-similarity': historical.engineVersion } : {}),
      ...(knowledge ? { 'knowledge-intelligence': knowledge.engineVersion } : {}),
    };

    const resultBase: TradeDecisionBase = {
      ...(opportunity ? { opportunity } : {}),
      marketBias: deterministicDirection,
      ...(noTradeReasonCode ? { noTradeReasonCode } : {}),
      stages: {
        setupDetection: { status: setupEvaluated ? 'evaluated' : 'not_evaluated', reason: setupReason },
        entryConfirmation: { status: entryConfirmed ? 'confirmed' : 'not_confirmed', reason: confirmationReason },
        riskApproval: {
          status: context.analysisOnly ? 'not_applicable' : proposalRiskApproved && accountRiskApproved ? 'approved' : 'rejected',
          reasons: context.analysisOnly
            ? ['Account and portfolio risk are not assessed for informational market signals; no account or execution is involved.']
            : riskApprovalReasons,
        },
        finalDecision: { action: decision, reason: finalReason },
      },
      confidence,
      confidencePct: confidencePercentage(confidence),
      confidenceBreakdown: {
        factors: [...confidenceResult.result.factors, ...(htfAlignment ? [{ factor: 'higher-timeframe-alignment', score: htfAlignment === 'aligned' ? 1 : htfAlignment === 'opposed' ? 0 : 0.5, weight: 0.1, explanation: `HTF alignment ${htfAlignment} applied ${htfAdjustment > 0 ? '+' : ''}${htfAdjustment.toFixed(1)} confidence adjustment.` }] : [])],
        contradictionPenalty: confidenceResult.result.contradictionPenalty,
        riskBlocked: confidenceResult.result.riskBlocked,
        dataQualityBlocked: confidenceResult.result.dataQualityBlocked,
        contradictionBlocked: confidenceResult.result.contradictionBlocked,
      },
      strategy: strategyName,
      supportingEvidence: evidence,
      contradictions,
      reasoning: reasoning.result.summary,
      explanation,
      engineVersions,
      decisionTrace,
      timestamp: new Date().toISOString(),
    };
    const result: TradeDecision = decision === 'BUY' || decision === 'SELL'
      ? { ...resultBase, decision, entry: entry!, entryZone: suppliedPlan!.zone, thesisInvalidation: suppliedPlan!.thesisInvalidation,
        protectiveStop: suppliedPlan!.protectiveStop, invalidation: invalidation!, targets: targets!, grossRiskReward: grossRiskReward!,
        netRiskReward: netRiskReward!, estimatedRoundTripCostRate: estimatedRoundTripCostRate! }
      : { ...resultBase, decision: 'NO_TRADE' };

    return {
      engineName: ENGINE_NAME,
      engineVersion: ENGINE_VERSION,
      timestamp: new Date().toISOString(),
      inputContextId: context.inputContextId,
      status: contradictionResult.status === 'failed' ? 'failed' : hasHighContradiction || dataQualityBlocked || strategyExecutionBlocked ? 'degraded' : 'ok',
      result,
      confidence,
      evidence: [
        ...evidence,
        ...market.context.evidence,
        ...market.indicators.evidence,
        ...market.liquidity.evidence,
        ...market.patterns.evidence,
        ...market.regime.evidence,
        ...contradictionResult.evidence,
        ...confidenceResult.evidence,
        ...optionalEvidence,
        ...reasoning.evidence,
        ...risk.evidence,
        ...portfolio.evidence,
      ],
      warnings: [
        ...market.dataQuality.warnings,
        ...market.context.warnings,
        ...market.indicators.warnings,
        ...market.liquidity.warnings,
        ...market.patterns.warnings,
        ...market.regime.warnings,
        ...contradictionResult.warnings,
        ...confidenceResult.warnings,
        ...(ml?.warnings ?? []),
        ...(historical?.warnings ?? []),
        ...(knowledge?.warnings ?? []),
        ...reasoning.warnings,
        ...market.structure.warnings,
        ...market.strategy.warnings,
      ],
      latencyMs: performance.now() - startedAt,
    };
  },
};
