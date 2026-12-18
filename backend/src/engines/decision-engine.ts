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

export type TradeDecisionType = 'BUY' | 'SELL' | 'NO_TRADE';

export interface DecisionEngineContext extends EngineContext {
  assumptions: DecisionAssumptions;
  /** Informational market analysis must not load or imply a simulated account. */
  analysisOnly?: boolean;
  entryZone?: { low: number; high: number };
  tradePlan?: { zone: { low: number; high: number }; invalidation: number; targets: { price: number }[] };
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

interface TradeDecisionBase {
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
  | { decision: 'NO_TRADE'; entry?: never; entryZone?: never; invalidation?: never; targets?: never }
  | { decision: 'BUY' | 'SELL'; entry: number; entryZone: { low: number; high: number }; invalidation: number; targets: { price: number }[] }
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
  const entry = context.candles.at(-1)?.close;
  if (!entry || context.candleClosure !== 'verified_closed') return undefined;
  const structure = market.structure.result;
  const invalidation = direction === 'buy'
    ? structure.lows.filter((point) => point.value < entry).sort((a, b) => b.value - a.value)[0]?.value
    : structure.highs.filter((point) => point.value > entry).sort((a, b) => a.value - b.value)[0]?.value;
  const target = direction === 'buy'
    ? structure.highs.filter((point) => point.value > entry).sort((a, b) => a.value - b.value)[0]?.value
    : structure.lows.filter((point) => point.value < entry).sort((a, b) => b.value - a.value)[0]?.value;
  const minimumRiskReward = Math.max(context.risk.limits.minRiskReward, context.assumptions.minimumRiskReward);
  if (invalidation && target) {
    const risk = Math.abs(entry - invalidation);
    const reward = Math.abs(target - entry);
    if (risk > 0 && reward / risk >= minimumRiskReward) {
      return { zone: { low: entry, high: entry }, invalidation, targets: [{ price: target }] };
    }
  }

  // Confirmed swing levels are preferred. When the market is trending but its recent
  // structure has no usable target/stop pair, use a transparent ATR-based fallback
  // rather than silently suppressing every otherwise valid directional setup.
  const currentAtr = market.context.result.atr;
  if (!Number.isFinite(currentAtr) || !currentAtr || currentAtr <= 0) return undefined;
  const stopDistance = currentAtr * 1.5;
  const targetDistance = stopDistance * minimumRiskReward;
  const atrInvalidation = direction === 'buy' ? entry - stopDistance : entry + stopDistance;
  const atrTarget = direction === 'buy' ? entry + targetDistance : entry - targetDistance;
  if (atrInvalidation <= 0 || atrTarget <= 0) return undefined;
  return { zone: { low: entry, high: entry }, invalidation: atrInvalidation, targets: [{ price: atrTarget }] };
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
    const htfContexts = market.context.result.trend.multiTimeframe ?? [];
    // Use the dominant available higher timeframe (1D, then 4H, then 1H) for the hard alignment gate.
    // A single counter-trend intermediate frame must not veto a setup when the dominant frame agrees.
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
      && Number.isFinite(suppliedPlan.invalidation) && suppliedPlan.invalidation > 0
      && suppliedPlan.targets.length > 0 && suppliedPlan.targets.every((target) => Number.isFinite(target.price) && target.price > 0)
      && (direction === 'buy' ? suppliedPlan.invalidation < suppliedPlan.zone.high && suppliedPlan.targets.every((target) => target.price > suppliedPlan.zone.high)
        : direction === 'sell' ? suppliedPlan.invalidation > suppliedPlan.zone.high && suppliedPlan.targets.every((target) => target.price < suppliedPlan.zone.high) : false));
    const entryConfirmed = validPlan && context.candleClosure === 'verified_closed';
    const timeframeSupportsHigherContext = ['1m', '3m', '5m', '15m', '30m', '1h', '4h'].includes(context.timeframe);
    const missingHigherTimeframeContext = timeframeSupportsHigherContext && htfContexts.length === 0 && hasDirectionalEvidence && validPlan && entryConfirmed;
    const setupReason = setupEvaluated ? `Eligible strategies produced ${direction} directional evidence; every eligible contribution is included in the trace.` : 'No trend/regime-eligible strategy produced directional setup evidence.';
    const confirmationReason = validPlan && context.candleClosure === 'verified_closed'
      ? 'A completed candle and a valid swing- or ATR-based entry, invalidation, and target plan are available.'
      : !validPlan ? 'No defensible structural entry, invalidation, and target plan is available.'
        : 'The latest candle is not verified closed.';
    const accountRiskApproved = risk.result.accountApproved && portfolio.result.accountApproved;
    const proposalRiskApproved = risk.result.approved && portfolio.result.approved;
    const hardRejected = dataQualityBlocked || !accountRiskApproved || !proposalRiskApproved || hasHighContradiction
      || hasHigherTimeframeConflict || missingHigherTimeframeContext;
    const directionForAction = direction === 'buy' ? 'BUY' : direction === 'sell' ? 'SELL' : undefined;
    const decision: TradeDecisionType = !hasDirectionalEvidence || hardRejected ? 'NO_TRADE'
      : entryConfirmed && confidence >= assumptions.minimumConfidence && !hasHighContradiction && !hasMediumContradiction && !strategyExecutionBlocked && proposalRiskApproved ? directionForAction ?? 'NO_TRADE'
        : 'NO_TRADE';
    const finalReason = decision === 'BUY' || decision === 'SELL'
      ? `${decision} recommendation: trend/regime-eligible strategy evidence, completed-candle confirmation, a confirmed swing- or ATR-based invalidation/target plan meeting the configured minimum risk/reward, risk approval, and confidence threshold passed.`
      : dataQualityBlocked ? 'No trade: market data quality is blocked.'
          : hasHigherTimeframeConflict ? 'No trade: a supplied higher timeframe opposes the primary directional setup.'
            : missingHigherTimeframeContext ? 'No trade: aligned higher-timeframe context is missing; lower-timeframe evidence is not promoted as confirmed.'
            : hasHighContradiction ? 'No trade: a high-severity contradiction blocks the decision.'
            : !accountRiskApproved || !proposalRiskApproved ? `No trade: risk approval rejected. ${riskApprovalReasons.join(' ')}`
              : strategyExecutionBlocked ? `No trade: a strategy detector failed. ${market.strategy.result.executionFailures.map((failure) => `${failure.strategy}: ${failure.message}`).join(' ')}`
                : !hasDirectionalEvidence ? (market.context.result.trend.direction === 'neutral' || market.context.result.trend.direction === 'unknown'
                  ? 'No trade: no directional bias; aggregate strategy confluence and the trend ensemble are neutral.'
                  : 'No trade: directional confluence did not meet its score and support threshold.')
                  : hasMediumContradiction ? 'No trade: opposing evidence prevents confirmation.'
                    : !validPlan ? 'No trade: directional evidence lacks a defensible structural plan.'
                      : !entryConfirmed ? 'No trade: the candle close is not confirmed.'
                        : `No trade: confidence score ${confidencePercentage(confidence)}% is below the ${confidencePercentage(assumptions.minimumConfidence)}% action threshold.`;
    const noTradeReasonCode: NoTradeReasonCode | undefined = decision !== 'NO_TRADE' ? undefined
      : dataQualityBlocked ? NO_TRADE_REASONS.DATA_QUALITY_BLOCKED
        : hasHigherTimeframeConflict ? NO_TRADE_REASONS.HIGHER_TIMEFRAME_CONFLICT
          : missingHigherTimeframeContext ? NO_TRADE_REASONS.MULTI_TIMEFRAME_DATA_MISSING
            : hasHighContradiction ? NO_TRADE_REASONS.HIGH_SEVERITY_CONTRADICTION
              : !accountRiskApproved || !proposalRiskApproved ? NO_TRADE_REASONS.RISK_REJECTED
                : strategyExecutionBlocked ? NO_TRADE_REASONS.STRATEGY_DETECTOR_FAILED
                  : !hasDirectionalEvidence ? NO_TRADE_REASONS.NO_DIRECTIONAL_EVIDENCE
                    : hasMediumContradiction ? NO_TRADE_REASONS.MEDIUM_SEVERITY_CONTRADICTION
                      : !validPlan ? NO_TRADE_REASONS.NO_STRUCTURAL_PLAN
                        : !entryConfirmed ? NO_TRADE_REASONS.CANDLE_NOT_CONFIRMED
                          : NO_TRADE_REASONS.CONFIDENCE_BELOW_THRESHOLD;
    const explanation = `${finalReason}${contradictions.length ? ` ${contradictions.join(' ')}` : ''}`;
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
        { name: 'higher_timeframe_context', passed: htfContexts.length > 0 ? !hasHigherTimeframeConflict : false, reason: htfContexts.length
          ? hasHigherTimeframeConflict ? `One or more supplied higher timeframes oppose the primary direction: ${htfContexts.filter((item) => item.alignmentWithPrimary === 'opposed').map((item) => item.timeframe).join(', ')}.`
            : `${htfContexts.map((item) => `${item.timeframe}:${item.alignmentWithPrimary}`).join(', ')}; HTF alignment adjusts confidence by ${htfAdjustment > 0 ? '+' : ''}${htfAdjustment.toFixed(1)}.`
          : 'No completed aligned higher-timeframe series supplied; lower-timeframe evidence is not promoted as confirmed.' },
        { name: 'data_quality', passed: !dataQualityBlocked, reason: dataQualityBlocked ? market.dataQuality.result.anomalies.join(' ') || 'Data quality requirements failed.' : 'Closed-candle data quality checks passed.' },
        { name: 'strategy_execution', passed: !strategyExecutionBlocked, reason: strategyExecutionBlocked ? `${market.strategy.result.executionFailures.length} detector failure(s) were reported.` : 'Strategy detectors completed without errors.' },
        { name: 'structural_plan', passed: validPlan, reason: validPlan ? 'Entry zone, invalidation, and target levels are directionally valid.' : 'A structural entry, invalidation, and target plan is missing or invalid.' },
        { name: 'candle_confirmation', passed: context.candleClosure === 'verified_closed', reason: context.candleClosure === 'verified_closed' ? 'Latest analyzed candle is verified closed.' : 'Latest analyzed candle is not verified closed.' },
        { name: 'risk', passed: accountRiskApproved && proposalRiskApproved, reason: riskApprovalReasons.join(' ') || (context.analysisOnly ? 'Account execution risk is not applicable to informational analysis.' : 'Risk checks passed.') },
        { name: 'confidence', passed: confidence >= assumptions.minimumConfidence, reason: `Score ${confidencePercentage(confidence)}%; action threshold ${confidencePercentage(assumptions.minimumConfidence)}%.` },
        { name: 'conflicts', passed: !hasHighContradiction && !hasMediumContradiction, reason: contradictions.join(' ') || 'No decision-blocking conflicts detected.' },
      ],
      finalAction: { action: decision, reason: finalReason, ...(noTradeReasonCode ? { reasonCode: noTradeReasonCode } : {}) },
      assumptions,
    };
    let entry: number | undefined;
    let invalidation: number | undefined;
    let targets: { price: number }[] | undefined;
    if ((decision === 'BUY' || decision === 'SELL') && validPlan) {
      entry = suppliedPlan!.zone.high;
      invalidation = suppliedPlan!.invalidation;
      targets = suppliedPlan!.targets.map(({ price }) => ({ price }));
    }

    const engineVersions: Record<string, string> = {
      'master-decision': ENGINE_VERSION,
      'data-quality': market.dataQuality.engineVersion,
      'market-context': market.context.engineVersion,
      'trend-config': market.context.result.trend.configVersion,
      'market-structure': market.structure.engineVersion,
      'liquidity-intelligence': market.liquidity.engineVersion,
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
      ? { ...resultBase, decision, entry: entry!, entryZone: suppliedPlan!.zone, invalidation: invalidation!, targets: targets! }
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
