import type { TrendDirection, TrendStrength, TrendPhase, VolatilityLevel, TrendComponentScore } from '../../../src/lib/trend';
import type { EngineContext, EngineEvidence, EngineResult, IntelligenceEngine } from './contracts';
import { marketContextEngine, type MarketContextAnalysis } from './market-context-engine';

export type MarketRegime = 'strong-uptrend' | 'strong-downtrend' | 'weak-trend' | 'trending' | 'ranging' | 'high-volatility' | 'low-volatility' | 'volatility-expansion' | 'volatility-contraction' | 'breakout' | 'transition' | 'uncertain' | 'compression' | 'volatile';

export interface RegimeAnalysis {
  regime: MarketRegime;
  direction: TrendDirection;
  strength: TrendStrength;
  volatility: VolatilityLevel;
  phase: TrendPhase;
  components: Record<string, TrendComponentScore>;
  confidence: number;
  confidenceSemantics: 'evidence_score_not_calibrated_probability';
  reasons: string[];
  detectorVersion: string;
  invalidationConditions: string[];
}

export interface RegimeEngineContext extends EngineContext {
  marketContext?: EngineResult<MarketContextAnalysis>;
}

const ENGINE_NAME = 'market-regime';
const ENGINE_VERSION = '2.0.0';

function classify(context: MarketContextAnalysis): RegimeAnalysis {
  const trend = context.trend;
  return {
    regime: trend.regime,
    direction: trend.direction,
    strength: trend.strength,
    volatility: trend.volatility,
    phase: trend.phase,
    components: trend.components,
    confidence: trend.confidence,
    confidenceSemantics: trend.confidenceSemantics,
    reasons: [...trend.reasons],
    detectorVersion: ENGINE_VERSION,
    invalidationConditions: [
      'A later completed candle changes a confirmed swing, closes through the structural invalidation, or materially changes the independent evidence score.',
      ...(trend.lastConfirmedStructureEvent?.invalidation === undefined ? [] : [`A completed close through ${trend.lastConfirmedStructureEvent.invalidation} invalidates the latest structural event.`]),
    ],
  };
}

export const marketRegimeEngine: IntelligenceEngine<RegimeAnalysis> & {
  analyze(context: RegimeEngineContext): EngineResult<RegimeAnalysis>;
} = {
  name: ENGINE_NAME,
  version: ENGINE_VERSION,
  analyze(context: RegimeEngineContext): EngineResult<RegimeAnalysis> {
    const startedAt = performance.now();
    const marketContext = context.marketContext ?? marketContextEngine.analyze(context);
    const result = classify(marketContext.result);
    const evidence: EngineEvidence[] = Object.entries(result.components).map(([family, component]) => ({
      id: `${ENGINE_NAME}:${family}`, kind: 'calculated', source: ENGINE_NAME,
      correlationGroup: family === 'momentum' || family === 'movingAverage' ? 'price-derived-trend' : family,
      direction: component.score === null ? 'neutral' : component.score > 0 ? 'bullish' : component.score < 0 ? 'bearish' : 'neutral',
      ...(component.score === null ? {} : { score: Math.abs(component.score) }),
      explanation: component.explanation,
    }));
    return {
      engineName: ENGINE_NAME,
      engineVersion: ENGINE_VERSION,
      timestamp: new Date().toISOString(),
      inputContextId: context.inputContextId,
      status: marketContext.status === 'failed' ? 'failed' : result.regime === 'uncertain' ? 'degraded' : 'ok',
      result,
      confidence: result.confidence,
      evidence,
      warnings: marketContext.warnings,
      latencyMs: performance.now() - startedAt,
    };
  },
};
