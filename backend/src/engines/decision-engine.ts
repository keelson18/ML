import type { Side, Signal } from '../../../src/lib/types';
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

export type TradeDecisionType = 'BUY' | 'SELL' | 'HOLD' | 'WATCH' | 'NO_TRADE';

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
    finalDecision: { action: 'BUY' | 'SELL' | 'WATCH' | 'NO_TRADE'; reason: string };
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
  timestamp: string;
}

const ENGINE_NAME = 'master-decision';
const ENGINE_VERSION = '1.1.0';
export const CONFIDENCE_ACTION_THRESHOLD = 0.55;

export function confidencePercentage(confidence: number): number {
  return Math.floor(Math.min(1, Math.max(0, confidence)) * 1000 + 0.5) / 10;
}

function atr14(candles: DecisionEngineContext['candles']): number | undefined {
  if (candles.length < 15) return undefined;
  const ranges = candles.slice(-14).map((candle, index, sample) => {
    const previousClose = index === 0 ? candles[candles.length - 15]!.close : sample[index - 1]!.close;
    return Math.max(candle.high - candle.low, Math.abs(candle.high - previousClose), Math.abs(candle.low - previousClose));
  });
  const value = ranges.reduce((sum, range) => sum + range, 0) / ranges.length;
  return Number.isFinite(value) && value > 0 ? value : undefined;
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
    const selectedSignals = signals.filter((signal) => signal.strategyId === selectedStrategy.id);
    const selectedScores = signalScore(selectedSignals);
    const biasScores = selectedScores;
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

    const hasDirectionalEvidence = selectedScores.buy > 0 || selectedScores.sell > 0;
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
    const setupEvaluated = selectedScores.buy > 0 || selectedScores.sell > 0;
    const suppliedPlan = context.tradePlan;
    const validPlan = Boolean(suppliedPlan
      && Number.isFinite(suppliedPlan.zone.low) && Number.isFinite(suppliedPlan.zone.high)
      && suppliedPlan.zone.low > 0 && suppliedPlan.zone.high >= suppliedPlan.zone.low
      && Number.isFinite(suppliedPlan.invalidation) && suppliedPlan.invalidation > 0
      && suppliedPlan.targets.length > 0 && suppliedPlan.targets.every((target) => Number.isFinite(target.price) && target.price > 0)
      && (direction === 'buy' ? suppliedPlan.invalidation < suppliedPlan.zone.high && suppliedPlan.targets.every((target) => target.price > suppliedPlan.zone.high)
        : direction === 'sell' ? suppliedPlan.invalidation > suppliedPlan.zone.high && suppliedPlan.targets.every((target) => target.price < suppliedPlan.zone.high) : false));
    const candleConfirmed = !suppliedPlan && context.candleClosure === 'verified_closed' && context.candles.length > 0;
    const entryConfirmed = validPlan || candleConfirmed;
    const setupReason = setupEvaluated ? `Selected strategy ${strategyName} produced ${direction} directional evidence.` : `Selected strategy ${strategyName} produced no directional bias.`;
    const confirmationReason = validPlan ? 'A plan with a valid zone, invalidation, and target levels was supplied.'
      : candleConfirmed ? 'Close-confirmed bias: the latest candle is verified closed; no executor trigger is implied.'
        : 'Entry confirmation is unavailable because candle closure is not verified and no valid plan was supplied.';
    const accountRiskApproved = risk.result.accountApproved && portfolio.result.accountApproved;
    const proposalRiskApproved = risk.result.approved && portfolio.result.approved;
    const hardRejected = dataQualityBlocked || !accountRiskApproved || !proposalRiskApproved || hasHighContradiction;
    const directionForAction = direction === 'buy' ? 'BUY' : direction === 'sell' ? 'SELL' : undefined;
    const decision: TradeDecisionType = !hasDirectionalEvidence || hardRejected ? 'NO_TRADE'
      : entryConfirmed && confidence >= CONFIDENCE_ACTION_THRESHOLD && !hasHighContradiction && !hasMediumContradiction && !strategyExecutionBlocked && proposalRiskApproved ? directionForAction ?? 'WATCH'
        : 'WATCH';
    const finalReason = decision === 'BUY' || decision === 'SELL'
      ? `${decision} recommendation: selected-strategy bias, closed-candle confirmation, risk approval, and confidence threshold passed.`
      : decision === 'WATCH'
        ? strategyExecutionBlocked ? `Watch ${direction}; the selected strategy reported an execution failure, so an action is withheld.`
          : `Watch ${direction}; directional evidence exists, but confidence, confirmation, or a soft contradiction does not support an action.`
        : dataQualityBlocked ? 'No trade: market data quality is blocked.'
          : hasHighContradiction ? 'No trade: a high-severity contradiction blocks the decision.'
            : !accountRiskApproved || !proposalRiskApproved ? `No trade: risk approval rejected. ${riskApprovalReasons.join(' ')}`
              : `No trade: selected strategy ${strategyName} has no directional bias.`;
    const explanation = `${finalReason}${contradictions.length ? ` ${contradictions.join(' ')}` : ''}`;
    let entry: number | undefined;
    let invalidation: number | undefined;
    let targets: { price: number }[] | undefined;
    if (decision === 'BUY' || decision === 'SELL') {
      entry = validPlan ? context.tradePlan!.zone.high : context.candles.at(-1)!.close;
      const atr = atr14(context.candles);
      invalidation = validPlan ? context.tradePlan!.invalidation
        : atr === undefined ? undefined : decision === 'BUY' ? entry - 1.5 * atr : entry + 1.5 * atr;
      targets = validPlan ? context.tradePlan!.targets.map(({ price }) => ({ price }))
        : invalidation === undefined ? undefined : [{ price: decision === 'BUY' ? entry + 3 * (entry - invalidation) : entry - 3 * (invalidation - entry) }];
      if (!invalidation || !targets?.length || targets.some((target) => !Number.isFinite(target.price) || target.price <= 0)) {
        entry = undefined; invalidation = undefined; targets = undefined;
      }
    }

    const engineVersions: Record<string, string> = {
      'master-decision': ENGINE_VERSION,
      'data-quality': market.dataQuality.engineVersion,
      'market-context': market.context.engineVersion,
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
      entryZone: decision === 'BUY' || decision === 'SELL' ? context.tradePlan?.zone : undefined,
      invalidation: decision === 'BUY' || decision === 'SELL' ? invalidation : undefined,
      targets: decision === 'BUY' || decision === 'SELL' ? targets : undefined,
      strategy: strategyName,
      supportingEvidence: evidence,
      contradictions,
      reasoning: reasoning.result.summary,
      explanation,
      engineVersions,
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
