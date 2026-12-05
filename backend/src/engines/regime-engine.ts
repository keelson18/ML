import type { EngineContext, EngineEvidence, EngineResult, IntelligenceEngine } from './contracts';
import { marketContextEngine, type MarketContextAnalysis } from './market-context-engine';

export type MarketRegime = 'strong-uptrend' | 'strong-downtrend' | 'weak-trend' | 'trending' | 'ranging' | 'high-volatility' | 'low-volatility' | 'volatility-expansion' | 'volatility-contraction' | 'breakout' | 'transition' | 'uncertain';

export interface RegimeAnalysis {
  regime: MarketRegime;
  confidence: number;
  reasons: string[];
  detectorVersion: string;
  invalidationConditions: string[];
}

export interface RegimeEngineContext extends EngineContext {
  marketContext?: EngineResult<MarketContextAnalysis>;
}

const ENGINE_NAME = 'market-regime';
const ENGINE_VERSION = '1.1.0';

function classify(context: MarketContextAnalysis): RegimeAnalysis {
  const reasons: string[] = [];
  const invalidationConditions = ['A completed candle materially contradicts the current structure or volatility classification.'];
  const base = (regime: MarketRegime, confidence: number): RegimeAnalysis => ({ regime, confidence, reasons, detectorVersion: ENGINE_VERSION, invalidationConditions });
  if (context.regimeCandidates.includes('breakout')) {
    reasons.push('A market-structure breakout was detected.');
    return base('breakout', 0.75);
  }
  if (context.volatilityState === 'high') {
    reasons.push('ATR percentage is above the configured high-volatility threshold.');
    return base('high-volatility', 0.7);
  }
  if (context.volatilityState === 'low') {
    reasons.push('ATR percentage is below the configured low-volatility threshold.');
    return base('low-volatility', 0.7);
  }
  if (context.trendState === 'bullish' || context.trendState === 'bearish') {
    reasons.push(`Structure is ${context.trendState} with measurable trend strength.`);
    const direction = context.trendState === 'bullish' ? 'up' : 'down';
    const strong = context.atrPct !== undefined && context.atrPct > 0 && (context.rsi === undefined || (direction === 'up' ? context.rsi >= 55 : context.rsi <= 45));
    reasons.push(`Momentum ${context.momentumState} ${strong ? 'supports' : 'does not strongly confirm'} structural direction.`);
    return base(strong ? `strong-${direction}trend` : 'weak-trend', strong ? 0.7 : 0.5);
  }
  if (context.trendState === 'ranging' || context.trendState === 'consolidating') {
    reasons.push(`Structure is ${context.trendState}.`);
    return base('ranging', 0.65);
  }
  reasons.push('Available context does not support a stable regime classification.');
  return base('uncertain', 0.2);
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
    const evidence: EngineEvidence[] = result.reasons.map((reason, index) => ({
      id: `${ENGINE_NAME}:reason:${index}`,
      kind: 'calculated',
      source: ENGINE_NAME,
      direction: 'neutral',
      score: result.confidence,
      explanation: reason,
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
