import { describe, expect, it } from 'vitest';
import { computeMlFeatures, computeRsi, computeThreeClassLabels, ML_FEATURE_NAMES, type MlCandle } from './ml-features';

function flatCandles(count: number): MlCandle[] {
  return Array.from({ length: count }, (_, index) => ({
    time: index,
    open: 100,
    high: 100,
    low: 100,
    close: 100,
    volume: 1,
  }));
}

describe('ML feature engineering', () => {
  it('exposes a stable, unique ordered feature contract for the regime-aware OHLCV model', () => {
    expect(ML_FEATURE_NAMES).toHaveLength(18);
    expect(new Set(ML_FEATURE_NAMES).size).toBe(ML_FEATURE_NAMES.length);
  });
  it('adds finite causal regime features for trend, volatility and range context', () => {
    const candles = Array.from({ length: 320 }, (_, index) => {
      const close = 100 + index * 0.08 + Math.sin(index / 5) * 0.4;
      const open = index ? 100 + (index - 1) * 0.08 + Math.sin((index - 1) / 5) * 0.4 : close;
      return { time: index, open, close, high: Math.max(open, close) + 0.2, low: Math.min(open, close) - 0.2, volume: 10 + index % 4 };
    });
    const result = computeMlFeatures(candles, { includeUnlabeledTail: true });
    const row = result.features.at(-1)!;
    expect(row).toHaveLength(ML_FEATURE_NAMES.length);
    expect(row.slice(-4).every(Number.isFinite)).toBe(true);
    expect(row.at(-4)).toBe(1);
    expect(row.at(-2)).toBeGreaterThan(0);
    expect(row.at(-1)).toBeGreaterThanOrEqual(0);
    expect(row.at(-1)).toBeLessThanOrEqual(1);
  });

  it('uses neutral RSI when the warmup window has no gains or losses', () => {
    expect(computeRsi(Array(20).fill(100))[14]).toBe(50);
    expect(computeRsi(Array(20).fill(100)).every(Number.isFinite)).toBe(true);
  });

  it('retains neutral labels when the forward move does not exceed the ATR threshold', () => {
    const candles = flatCandles(320).map((candle, index) => {
      const close = 100 + index * 0.001;
      return { ...candle, open: close, close, high: close + 0.01, low: close - 0.01 };
    });
    const permissive = computeMlFeatures(candles, { minimumMoveAtr: 0.1 });
    const strict = computeMlFeatures(candles, { minimumMoveAtr: 5 });

    expect(permissive.features.length).toBeGreaterThan(50);
    expect(permissive.features.every((row) => row.length === ML_FEATURE_NAMES.length)).toBe(true);
    expect(permissive.labels).toHaveLength(permissive.features.length);
    expect(permissive.sampleIndices).toHaveLength(permissive.features.length);
    expect(permissive.forwardReturns).toHaveLength(permissive.features.length);
    expect(strict.features).toHaveLength(permissive.features.length);
    expect(strict.labels).toHaveLength(strict.features.length);
    expect(strict.labels.filter((label) => label !== null).length).toBe(strict.features.length);
    expect(strict.labels.filter((label) => label === 1).length).toBeGreaterThan(0);
  });

  it('uses the same Wilder ATR labels as the production feature pipeline', () => {
    const candles = Array.from({ length: 320 }, (_, index) => {
      const close = 100 + Math.sin(index / 4) * 2 + index * 0.02;
      const previousClose = index === 0 ? close : 100 + Math.sin((index - 1) / 4) * 2 + (index - 1) * 0.02;
      const open = previousClose;
      return {
        time: index,
        open,
        close,
        high: Math.max(open, close) + 0.15 + (index % 5) * 0.02,
        low: Math.min(open, close) - 0.12 - (index % 3) * 0.03,
        volume: 10 + index % 7,
      };
    });
    const production = computeMlFeatures(candles, { minimumMoveAtr: 0.4 });
    const helper = computeThreeClassLabels(candles, production.sampleIndices, 5, 0.4);

    expect(helper.labels).toEqual(production.labels);
    expect(helper.forwardReturns).toEqual(production.forwardReturns);
  });

  it('can include the current candle for inference without inventing a forward label', () => {
    const candles = flatCandles(320).map((candle, index) => {
      const close = 100 + index * 0.1;
      return { ...candle, open: close, close, high: close + 0.01, low: close - 0.01 };
    });
    const latest = candles.at(-1)!;
    const previous = candles.at(-2)!;
    const inference = computeMlFeatures(candles, { includeUnlabeledTail: true });

    expect(inference.sampleIndices.at(-1)).toBe(candles.length - 1);
    expect(inference.features.at(-1)?.[0]).toBeCloseTo(latest.close / previous.close - 1);
    expect(inference.labels.at(-1)).toBeNull();
    expect(Number.isNaN(inference.forwardReturns.at(-1))).toBe(true);
  });

  it('rejects invalid label thresholds', () => {
    expect(() => computeMlFeatures(flatCandles(220), { minimumMoveAtr: Number.NaN })).toThrow('Minimum ATR move');
  });

  it('rejects malformed, non-finite, and out-of-order candles before feature calculation', () => {
    const validCandles = flatCandles(220);
    expect(() => computeMlFeatures(validCandles.map((candle, index) => index === 4 ? { ...candle, close: Number.NaN } : candle)))
      .toThrow(/non-finite/);
    expect(() => computeMlFeatures(validCandles.map((candle, index) => index === 4 ? { ...candle, low: 101 } : candle)))
      .toThrow(/inconsistent OHLC/);
    expect(() => computeMlFeatures(validCandles.map((candle, index) => index === 4 ? { ...candle, time: 3 } : candle)))
      .toThrow(/strictly increasing/);
  });

  it('rejects invalid RSI periods and non-positive closes', () => {
    expect(() => computeRsi([1, 2, 3], 0)).toThrow(/positive integer/);
    expect(() => computeRsi([1, 0, 3])).toThrow(/finite positive prices/);
  });
});
