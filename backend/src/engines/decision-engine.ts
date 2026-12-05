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

export type TradeDecisionType = 'BUY' | 'SELL' | 'NO_TRADE';

export interface DecisionEngineContext extends EngineContext {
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

export interface TradeDecision {
  decision: TradeDecisionType;
  marketBias: Side;
  stages: {
    setupDetection: { status: 'evaluated' | 'not_evaluated'; reason: string };
    entryConfirmation: { status: 'confirmed' | 'not_confirmed'; reason: string };
    riskApproval: { status: 'approved' | 'rejected' | 'not_applicable'; reasons: string[] };
    finalDecision: { action: 'BUY' | 'SELL' | 'NO_TRADE'; reason: string };
  };
  confidence: number;
  confidencePct: number;
  confidenceBreakdown?: {
    factors: ConfidenceFactor[];
    contradictionPenalty: number;
    riskBlocked: boolean;
    dataQualityBlocked: boolean;
    contradictionBlocked: boolean;
  };
  entry?: number;
  entryZone?: { low: number; high: number };
  invalidation?: number;
  targets?: { price: number }[];
  strategy: string;
  supportingEvidence: EngineEvidence[];
  contradictions: string[];
  reasoning: string;
  explanation: string;
  engineVersions: Record<string, string>;
  decisionTrace: {
    marketContext: { trend: string; volatility: string; momentum: string; session: string; regime: string };
    trendSnapshot?: TrendSnapshot;
    detectedPatterns: Array<{ name: string; direction: string; reason: string }>;
    selectedStrategy: { id: string; name: string; version: string };
    evaluatedStrategies: Array<{ id: string; name: string; version: string; contributed: boolean; status: 'eligible_and_contributed' | 'eligible_no_setup' | 'ineligible_with_reason' | 'failed_with_diagnostic'; reason: string }>;
    strategyFailures: Array<{ id: string; name: string; reason: string }>;
    directionalSupport: { buy: string[]; sell: string[] };
    countedEvidence: Array<{ id: string; source: string; direction?: string; correlationGroup?: string; score?: number }>;
    higherTimeframe: { available: false; reason: string };
    conflicts: string[];
    gates: Array<{ name: string; passed: boolean; reason: string }>;
    finalAction: { action: TradeDecisionType; reason: string };
  };
  timestamp: string;
}

const ENGINE_NAME = 'master-decision';
const ENGINE_VERSION = '1.1.0';
export const CONFIDENCE_ACTION_THRESHOLD = 0.55;

export function confidencePercentage(confidence: number): number {
  return Math.floor(Math.min(1, Math.max(0, confidence)) * 1000 + 0.5) / 10;
}

function signalScore(signals: Signal[]): { buy: number; sell: number } {
  return signals.reduce(
    (score, signal) => {
      if (signal.side === 'buy') score.buy += signal.confidence;
      if (signal.side === 'sell') score.sell += signal.confidence;
      return score;
    },
    { buy: 0, sell: 0 },
  );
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
  if (!invalidation || !target) return undefined;
  const risk = Math.abs(entry - invalidation);
  const reward = Math.abs(target - entry);
  if (!(risk > 0) || reward / risk < context.risk.limits.minRiskReward) return undefined;
  return { zone: { low: entry, high: entry }, invalidation, targets: [{ price: target }] };
}

export const masterDecisionEngine: IntelligenceEngine<TradeDecision> & {
  analyze(context: DecisionEngineContext): EngineResult<TradeDecision>;
} = {
  name: ENGINE_NAME,
  version: ENGINE_VERSION,

  analyze(context: DecisionEngineContext): EngineResult<TradeDecision> {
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
    const eligibleScores = signalScore(signals);
    const biasScores = eligibleScores;
    const evidence = directionalEvidence(signals);
    const dataQualityBlocked = market.dataQuality.status !== 'ok'
      || market.dataQuality.result.freshnessStatus !== 'fresh'
      || market.dataQuality.result.candleClosure !== 'verified_closed'
      || market.dataQuality.result.dataState !== 'ready'
      || !market.dataQuality.result.source;
    const strategyExecutionBlocked = market.strategy.result.executionFailures.length > 0;

    const deterministicDirection = biasScores.buy > biasScores.sell && biasScores.buy > 0
      ? 'buy' as const
      : biasScores.sell > biasScores.buy && biasScores.sell > 0
        ? 'sell' as const
        : 'neutral' as const;
    const mlDirection = ml?.result.prediction
      ? ml.result.prediction.prediction === 'up'
        ? 'buy' as const
        : ml.result.prediction.prediction === 'down'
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
      mlLineageComplete: ml?.result.lineageComplete,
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

    const hasDirectionalEvidence = eligibleScores.buy > 0 || eligibleScores.sell > 0;
    const hasHighContradiction = contradictionResult.result.blocksDecision;
    const hasMediumContradiction = contradictionResult.result.contradictions.some((item) => item.severity === 'medium');
    const direction = deterministicDirection;
    const optionalEvidence = [
      ...(ml?.evidence ?? []),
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
      modelProbability: ml?.result.prediction?.probability,
      modelCalibrated: ml?.result.calibrated,
    });
    const confidence = confidenceResult.result.overall;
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
    const setupReason = setupEvaluated ? `Eligible strategies produced ${direction} directional evidence; every eligible contribution is included in the trace.` : 'No trend/regime-eligible strategy produced directional setup evidence.';
    const confirmationReason = validPlan && context.candleClosure === 'verified_closed'
      ? 'A completed candle and a structurally supplied zone, invalidation, and target levels are available.'
      : !validPlan ? 'No defensible structural entry, invalidation, and target plan is available.'
        : 'The latest candle is not verified closed.';
    const accountRiskApproved = risk.result.accountApproved && portfolio.result.accountApproved;
    const proposalRiskApproved = risk.result.approved && portfolio.result.approved;
    const hardRejected = dataQualityBlocked || !accountRiskApproved || !proposalRiskApproved || hasHighContradiction;
    const directionForAction = direction === 'buy' ? 'BUY' : direction === 'sell' ? 'SELL' : undefined;
    const decision: TradeDecisionType = !hasDirectionalEvidence || hardRejected ? 'NO_TRADE'
      : entryConfirmed && confidence >= CONFIDENCE_ACTION_THRESHOLD && !hasHighContradiction && !hasMediumContradiction && !strategyExecutionBlocked && proposalRiskApproved ? directionForAction ?? 'NO_TRADE'
        : 'NO_TRADE';
    const finalReason = decision === 'BUY' || decision === 'SELL'
      ? `${decision} recommendation: trend/regime-eligible strategy evidence, completed-candle confirmation, a confirmed swing-level invalidation/target plan meeting the configured minimum risk/reward, risk approval, and confidence threshold passed.`
      : dataQualityBlocked ? 'No trade: market data quality is blocked.'
          : hasHighContradiction ? 'No trade: a high-severity contradiction blocks the decision.'
            : !accountRiskApproved || !proposalRiskApproved ? `No trade: risk approval rejected. ${riskApprovalReasons.join(' ')}`
              : strategyExecutionBlocked ? `No trade: a strategy detector failed. ${market.strategy.result.executionFailures.map((failure) => `${failure.strategy}: ${failure.message}`).join(' ')}`
                : !hasDirectionalEvidence ? 'No trade: no trend/regime-eligible strategy produced directional evidence.'
                  : hasMediumContradiction ? 'No trade: opposing evidence prevents confirmation.'
                    : !validPlan ? 'No trade: directional evidence lacks a defensible structural plan.'
                      : !entryConfirmed ? 'No trade: the candle close is not confirmed.'
                        : `No trade: confidence score ${confidencePercentage(confidence)}% is below the ${confidencePercentage(CONFIDENCE_ACTION_THRESHOLD)}% action threshold.`;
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
      detectedPatterns: market.patterns.result.patterns.map((pattern) => ({ name: pattern.strategy, direction: pattern.side, reason: pattern.reason })),
      selectedStrategy: { id: selectedStrategy.id, name: selectedStrategy.name, version: selectedStrategy.version },
      evaluatedStrategies: market.strategy.result.evaluatedStrategies,
      strategyFailures: market.strategy.result.executionFailures.map((failure) => ({ id: failure.strategyId, name: failure.strategy, reason: failure.message })),
      directionalSupport: {
        buy: signals.filter((signal) => signal.side === 'buy').map((signal) => `${signal.strategy}: ${signal.reason}`),
        sell: signals.filter((signal) => signal.side === 'sell').map((signal) => `${signal.strategy}: ${signal.reason}`),
      },
      countedEvidence: evidence.map(({ id, source, direction: evidenceDirection, correlationGroup, score }) => ({ id, source, direction: evidenceDirection, correlationGroup, score })),
      higherTimeframe: { available: false, reason: 'No aligned higher-timeframe series is currently passed to the master decision engine.' },
      conflicts: contradictions,
      gates: [
        { name: 'data_quality', passed: !dataQualityBlocked, reason: dataQualityBlocked ? market.dataQuality.result.anomalies.join(' ') || 'Data quality requirements failed.' : 'Closed-candle data quality checks passed.' },
        { name: 'strategy_execution', passed: !strategyExecutionBlocked, reason: strategyExecutionBlocked ? `${market.strategy.result.executionFailures.length} detector failure(s) were reported.` : 'Strategy detectors completed without errors.' },
        { name: 'structural_plan', passed: validPlan, reason: validPlan ? 'Entry zone, invalidation, and target levels are directionally valid.' : 'A structural entry, invalidation, and target plan is missing or invalid.' },
        { name: 'candle_confirmation', passed: context.candleClosure === 'verified_closed', reason: context.candleClosure === 'verified_closed' ? 'Latest analyzed candle is verified closed.' : 'Latest analyzed candle is not verified closed.' },
        { name: 'risk', passed: accountRiskApproved && proposalRiskApproved, reason: riskApprovalReasons.join(' ') || (context.analysisOnly ? 'Account execution risk is not applicable to informational analysis.' : 'Risk checks passed.') },
        { name: 'confidence', passed: confidence >= CONFIDENCE_ACTION_THRESHOLD, reason: `Score ${confidencePercentage(confidence)}%; action threshold ${confidencePercentage(CONFIDENCE_ACTION_THRESHOLD)}%.` },
        { name: 'conflicts', passed: !hasHighContradiction && !hasMediumContradiction, reason: contradictions.join(' ') || 'No decision-blocking conflicts detected.' },
      ],
      finalAction: { action: decision, reason: finalReason },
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

    const result: TradeDecision = {
      decision,
      marketBias: deterministicDirection,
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
        factors: confidenceResult.result.factors,
        contradictionPenalty: confidenceResult.result.contradictionPenalty,
        riskBlocked: confidenceResult.result.riskBlocked,
        dataQualityBlocked: confidenceResult.result.dataQualityBlocked,
        contradictionBlocked: confidenceResult.result.contradictionBlocked,
      },
      entry: decision === 'BUY' || decision === 'SELL' ? entry : undefined,
      entryZone: decision === 'BUY' || decision === 'SELL' ? suppliedPlan?.zone : undefined,
      invalidation: decision === 'BUY' || decision === 'SELL' ? invalidation : undefined,
      targets: decision === 'BUY' || decision === 'SELL' ? targets : undefined,
      strategy: strategyName,
      supportingEvidence: evidence,
      contradictions,
      reasoning: reasoning.result.summary,
      explanation,
      engineVersions,
      decisionTrace,
      timestamp: new Date().toISOString(),
    };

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
