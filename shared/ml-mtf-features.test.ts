import { describe, expect, it } from 'vitest';
import { computeMtfFeatures, mtfFeatureNames, requiredMtfTimeframes } from './ml-mtf-features';
import type { MlCandle } from './ml-features';

function series(count: number, start: number, step: number): MlCandle[] {
  return Array.from({ length: count }, (_, index) => {
    const close = 100 + index * 0.04 + Math.sin(index / 3);
    const open = close - 0.03;
    return {
      time: start + index * step,
      open,
      high: close + 0.2,
      low: open - 0.2,
      close,
      volume: 100 + index % 17,
    };
  });
}

describe('leak-safe MTF feature alignment', () => {
  it('declares the higher-timeframe inputs for supported base timeframes', () => {
    expect(requiredMtfTimeframes('15m')).toEqual(['1h', '4h']);
    expect(requiredMtfTimeframes('1h')).toEqual(['4h', '1d']);
    expect(requiredMtfTimeframes('4h')).toEqual(['1d']);
    expect(requiredMtfTimeframes('1d')).toEqual([]);
  });

  it('matches the persisted feature-vector dimensions for every MTF timeframe', () => {
    expect(mtfFeatureNames('15m')).toHaveLength(42);
    expect(mtfFeatureNames('30m')).toHaveLength(42);
    expect(mtfFeatureNames('1h')).toHaveLength(42);
    expect(mtfFeatureNames('4h')).toHaveLength(30);
  });

  it('aligns only completed higher-timeframe candles and never reads a future bar', () => {
    const base = series(300, 0, 3_600);
    const fourHour = series(200, -400 * 3_600, 4 * 3_600);
    const daily = series(80, -40 * 86_400, 86_400);
    const changedFourHour = fourHour.map((candle) => candle.time === 200 * 3_600
      ? { ...candle, open: candle.open + 20, high: candle.high + 20, low: candle.low + 20, close: candle.close + 20 }
      : candle);

    const original = computeMtfFeatures(base, '1h', { '4h': fourHour, '1d': daily });
    const changed = computeMtfFeatures(base, '1h', { '4h': changedFourHour, '1d': daily });

    expect(original.valid).toBe(true);
    expect(original.featureNames).toHaveLength(42);
    expect(original.features[0]).toHaveLength(42);
    // Base candle 200 closes at hour 201; the 4h candle opening at hour 200
    // is still forming and must not influence its feature row.
    expect(changed.features[0]).toEqual(original.features[0]);
    // Base candle 203 closes at hour 204; that same 4h candle is now closed.
    expect(changed.features[3]?.slice(14, 22)).not.toEqual(original.features[3]?.slice(14, 22));
  });

  it('uses the same SMA20-versus-SMA50 trend definition in higher-timeframe features', () => {
    const base = series(300, 0, 3_600);
    const originalFourHour = series(200, -400 * 3_600, 4 * 3_600);
    const pullbackIndex = 165;
    const priorNineteen = originalFourHour.slice(pullbackIndex - 19, pullbackIndex)
      .reduce((sum, candle) => sum + candle.close, 0) / 19;
    const pullbackClose = priorNineteen - 0.5;
    const fourHour = originalFourHour.map((candle, index) => index === pullbackIndex
      ? { ...candle, open: pullbackClose + 0.05, high: pullbackClose + 0.2, low: pullbackClose - 0.2, close: pullbackClose }
      : candle);
    const daily = series(80, -40 * 86_400, 86_400);

    const result = computeMtfFeatures(base, '1h', { '4h': fourHour, '1d': daily });
    // The pullback closes below its 20-bar average, but the 20-bar average
    // remains above the 50-bar average: the regime trend must stay positive.
    expect(result.features[0]?.[26]).toBe(1);
    expect(result.features[0]?.[27]).toBeGreaterThan(0);
  });

  it('includes the latest completed base candle only for inference tail rows', () => {
    const base = series(300, 0, 3_600);
    const fourHour = series(200, -400 * 3_600, 4 * 3_600);
    const daily = series(80, -40 * 86_400, 86_400);
    const training = computeMtfFeatures(base, '1h', { '4h': fourHour, '1d': daily });
    const inference = computeMtfFeatures(base, '1h', { '4h': fourHour, '1d': daily }, { includeUnlabeledTail: true });
    expect(training.sampleIndices.at(-1)).toBe(294);
    expect(inference.sampleIndices.at(-1)).toBe(299);
    expect(inference.labels.at(-1)).toBeNull();
  });

  it('fails closed when a required higher-timeframe history is missing', () => {
    const base = series(240, 0, 3_600);
    expect(() => computeMtfFeatures(base, '1h', { '4h': series(40, -200 * 3_600, 4 * 3_600) }))
      .toThrow(/51 closed 4h candles/);
  });

  it('rejects higher-timeframe history shorter than the 50-bar regime warmup', () => {
    const base = series(240, 0, 3_600);
    expect(() => computeMtfFeatures(base, '1h', { '4h': series(50, -200 * 3_600, 4 * 3_600), '1d': series(51, -60 * 86_400, 86_400) }))
      .toThrow(/51 closed 4h candles/);
  });

  it('does not invent rows when the higher-timeframe warmup is unavailable at the base close', () => {
    const base = series(240, 0, 3_600);
    const fourHour = series(80, 0, 4 * 3_600);
    const daily = series(30, 0, 86_400);
    const result = computeMtfFeatures(base, '1h', { '4h': fourHour, '1d': daily });
    // The base history spans fewer than 20 daily bars, so the daily feature
    // warmup cannot be satisfied. Returning no rows is safer than using future data.
    expect(result.features).toHaveLength(0);
    expect(result.sampleIndices).toHaveLength(0);
  });
});
