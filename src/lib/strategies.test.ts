import { describe, expect, it } from 'vitest';
import { getStrategy, runStrategy, STRATEGY_REGISTRY } from './strategies';
import type { Candle } from './types';

function risingCandles(count: number): Candle[] {
  return Array.from({ length: count }, (_, index) => {
    const close = 100 + index;
    return { time: index * 3600, open: close - 0.25, high: close + 1, low: close - 1, close, volume: 10 };
  });
}

describe('versioned configurable live strategies', () => {
  it('applies RSI mean-reversion parameters to detector behavior', () => {
    const candles = risingCandles(40);
    const defaults = runStrategy(candles, '1h', 'mean-reversion');
    const overridden = runStrategy(candles, '1h', 'mean-reversion', { period: 10, overbought: 101 });

    expect(defaults.some((signal) => signal.side === 'sell')).toBe(true);
    expect(overridden).toEqual([]);
    expect(defaults[0]?.strategyVersion).toBe('1.1.0');
  });

  // A confirmed swing-low sweep near 100 keeps the wick threshold price-scale independent.
  it('detects a stop-run rejection with a proportional lower-wick threshold', () => {
    const candles = Array.from({ length: 30 }, (_, index) => ({
      time: index * 3600, open: 100, high: 101, low: 99.5, close: 100, volume: 10,
    }));
    candles[25] = { ...candles[25]!, low: 98 };
    candles[29] = { ...candles[29]!, open: 99.4, low: 97.5, close: 99.5 };

    expect(runStrategy(candles, '1h', 'stop-run-reversal').map((signal) => signal.side)).toEqual(['buy']);
  });

  it('rejects unsupported, malformed, and incompatible configurations', () => {
    const candles = risingCandles(80);
    expect(runStrategy(candles, '1h', 'mean-reversion', { ignored: 5 })).toEqual([]);
    expect(runStrategy(candles, '1h', 'mean-reversion', { period: 10.5 })).toEqual([]);
    expect(runStrategy(candles, '1h', 'mean-reversion', { oversold: 80, overbought: 70 })).toEqual([]);
    expect(runStrategy(candles, '1w', 'mean-reversion')).toEqual([]);
  });

  it('publishes timeframe and parameter contracts for the active library strategies', () => {
    const ids = ['ma-crossover', 'rsi-divergence', 'trend-following', 'mean-reversion', 'donchian-breakout', 'support-resistance'];
    for (const id of ids) {
      const strategy = getStrategy(id);
      expect(strategy?.version).toBe('1.1.0');
      expect(strategy?.timeframes.length).toBeGreaterThan(0);
      expect(Object.keys(strategy?.defaultParameters ?? {}).length).toBeGreaterThan(0);
    }
  });

  // Declared numeric strategy inputs must be read by the detector or passed to its shared implementation.
  it('does not publish strategy parameters that detectors ignore', () => {
    for (const strategy of STRATEGY_REGISTRY) {
      const detector = strategy.detect.toString();
      if (detector.includes('trendFollowingStrategy.detect')) continue;
      for (const parameter of Object.keys(strategy.defaultParameters)) {
        expect(detector).toContain(`.${parameter}`);
      }
    }
  });

});
