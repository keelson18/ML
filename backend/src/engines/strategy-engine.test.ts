import { describe, expect, it } from 'vitest';
import type { TrendSnapshot } from '../../../src/lib/trend';
import { STRATEGY_REGISTRY, type Strategy } from '../../../src/lib/strategies/index';
import type { Signal } from '../../../src/lib/types';
import { strategyIntelligenceEngine, trendIneligibility } from './strategy-engine';

function snapshot(overrides: Partial<TrendSnapshot> = {}): TrendSnapshot {
  return {
    schemaVersion: '1.0.0', configVersion: 'trend-ensemble-1.0.1', symbol: 'BTCUSD', timeframe: '1h', inputContextId: 'fixture',
    dataState: 'ready', candleClosure: 'verified_closed', direction: 'up', strength: 'weak', regime: 'trending', volatility: 'normal', phase: 'developing',
    directionScore: 0.5, confidence: 0.5, confidenceSemantics: 'evidence_score_not_calibrated_probability',
    components: { structure: { score: 0.5, weight: 0.32, explanation: '' }, directionalMovement: { score: 0.4, weight: 0.24, explanation: '' }, movingAverage: { score: 0.4, weight: 0.22, explanation: '' }, momentum: { score: null, weight: 0.1, explanation: '' }, persistence: { score: 0.3, weight: 0.12, explanation: '' }, dataQuality: { score: 1, weight: 0, explanation: '' } },
    indicators: { adx: 18 }, candleTime: 1, asOf: new Date(0).toISOString(), reasons: [], higherTimeframe: { status: 'unavailable', reason: 'not supplied' },
    ...overrides,
  };
}

const candles = Array.from({ length: 100 }, (_, index) => ({ time: 1_700_000_000 + index * 3600, open: 100 + index / 10, high: 101 + index / 10, low: 99 + index / 10, close: 100 + index / 10, volume: 100 }));

describe('strategy directional evidence', () => {
  it('carries a neutral detector result from a moderate trend ensemble', () => {
    const previous = STRATEGY_REGISTRY.map((strategy) => strategy.detect);
    STRATEGY_REGISTRY.forEach((strategy) => { strategy.detect = () => []; });
    const trend = snapshot({ strength: 'moderate' });
    try {
      const quietCandles = candles.map((candle) => ({ ...candle, open: 100, high: 101, low: 99, close: 100 }));
      const result = strategyIntelligenceEngine.analyze({ inputContextId: 'carry', symbol: 'BTCUSD', timeframe: '1h', candles: quietCandles, trendSnapshot: trend });
      expect(result.result.aggregateDirection).toMatchObject({ direction: 'bullish', score: 0.4, trendCarry: true, reason: 'trend-ensemble carry' });
      expect(result.evidence.some((item) => item.source === 'aggregate-direction')).toBe(true);
    } finally {
      STRATEGY_REGISTRY.forEach((strategy, index) => { strategy.detect = previous[index]!; });
    }
  });

  it('carries a weak trend only when at least three independent trend components corroborate it', () => {
    const previous = STRATEGY_REGISTRY.map((strategy) => strategy.detect);
    STRATEGY_REGISTRY.forEach((strategy) => { strategy.detect = () => []; });
    try {
      const corroborated = strategyIntelligenceEngine.analyze({
        inputContextId: 'weak-trend-carry', symbol: 'BTCUSD', timeframe: '1h',
        candles: candles.map((candle) => ({ ...candle, open: 100, high: 101, low: 99, close: 100 })),
        trendSnapshot: snapshot({ strength: 'weak', directionScore: 0.42 }),
      });
      expect(corroborated.result.aggregateDirection).toMatchObject({
        direction: 'bullish', trendCarry: true, reason: 'corroborated weak trend carry',
      });

      const unsupported = strategyIntelligenceEngine.analyze({
        inputContextId: 'weak-trend-no-corroboration', symbol: 'BTCUSD', timeframe: '1h',
        candles,
        trendSnapshot: snapshot({
          strength: 'weak', directionScore: 0.42,
          components: {
            ...snapshot().components,
            structure: { score: 0.5, weight: 0.32, explanation: '' },
            directionalMovement: { score: -0.4, weight: 0.24, explanation: '' },
            movingAverage: { score: -0.4, weight: 0.22, explanation: '' },
            momentum: { score: -0.3, weight: 0.1, explanation: '' },
            persistence: { score: 0.3, weight: 0.12, explanation: '' },
          },
        }),
      });
      expect(unsupported.result.aggregateDirection.direction).toBe('neutral');
    } finally {
      STRATEGY_REGISTRY.forEach((strategy, index) => { strategy.detect = previous[index]!; });
    }
  });

  it('aggregates six buy signals and one sell signal irrespective of the selected strategy', () => {
    const previous = STRATEGY_REGISTRY.map((strategy) => strategy.detect);
    const active = STRATEGY_REGISTRY.filter((strategy) => ['ma-crossover', 'ema-trend', 'trend-following', 'trend-pullback', 'adx-trend-strength', 'trend-pullback-structure', 'macd-momentum'].includes(strategy.id));
    try {
      STRATEGY_REGISTRY.forEach((strategy) => {
        strategy.detect = () => active.includes(strategy)
          ? [{ strategy: strategy.name, side: strategy.id === 'macd-momentum' ? 'sell' : 'buy', confidence: 0.7, reason: 'fixture' } as Signal]
          : [];
      });
      const result = strategyIntelligenceEngine.analyze({ inputContextId: 'confluence', symbol: 'BTCUSD', timeframe: '1h', candles, trendSnapshot: snapshot({ strength: 'strong', components: { ...snapshot().components, momentum: { score: 0.3, weight: 0.1, explanation: '' } }, lastConfirmedStructureEvent: { type: 'BOS', confirmationTime: 1 } }) });
      expect(result.result.aggregateDirection.direction).toBe('bullish');
      expect(result.result.aggregateDirection.supporting.length).toBe(6);
      expect(result.result.aggregateDirection.opposing).toContain('macd-momentum');
    } finally {
      STRATEGY_REGISTRY.forEach((strategy, index) => { strategy.detect = previous[index]!; });
    }
  });

  it('allows weak directional trends by default and honors moderate mode', () => {
    const trend = snapshot();
    const strategy = STRATEGY_REGISTRY.find((item) => item.id === 'trend-following') as Strategy;
    expect(trendIneligibility(strategy, trend, 'weak')).toBeUndefined();
    expect(trendIneligibility(strategy, trend, 'moderate')).toContain('configured strength');
    const momentum = STRATEGY_REGISTRY.find((item) => item.id === 'macd-momentum') as Strategy;
    expect(trendIneligibility(momentum, trend, 'weak')).toBeUndefined();
    expect(trendIneligibility(momentum, snapshot({ components: { ...trend.components, momentum: { score: -0.2, weight: 0.1, explanation: '' } } }), 'weak')).toContain('not confirmed');
  });
});
