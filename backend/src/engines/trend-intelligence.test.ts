import { describe, expect, it } from 'vitest';
import type { Candle } from '../../../src/lib/types';
import { adx } from '../../../src/lib/indicators/adx';
import { indicatorIntelligenceEngine } from './indicator-engine';
import { marketContextEngine } from './market-context-engine';
import { marketRegimeEngine } from './regime-engine';
import { liquidityIntelligenceEngine } from './liquidity-engine';

function wave(count: number, drift = 0): Candle[] {
  return Array.from({ length: count }, (_, index) => {
    const close = 100 + drift * index + Math.sin(index * Math.PI / 6) * 2;
    return { time: index * 60, open: close - 0.1, high: close + 0.25, low: close - 0.25, close, volume: index % 3 ? 100 : 0 };
  });
}

const context = (candles: Candle[]) => ({ inputContextId: 'trend-fixture', symbol: 'BTCUSD', timeframe: '1h' as const, candles, candleClosure: 'verified_closed' as const });

describe('trend and regime ensemble', () => {
  it('keeps insufficient samples unknown and behavior uncertain', () => {
    const market = marketContextEngine.analyze(context(wave(30, 0.2)));
    expect(market.result.trend.direction).toBe('unknown');
    expect(market.result.trend.strength).toBe('unknown');
    expect(market.result.trend.regime).toBe('uncertain');
    expect(market.status).toBe('degraded');
  });

  it('keeps up and down directions separate from volatility and trend strength', () => {
    const up = marketContextEngine.analyze(context(wave(140, 0.18))).result.trend;
    const down = marketContextEngine.analyze(context(wave(140, -0.18))).result.trend;
    expect(up.direction).toBe('up');
    expect(down.direction).toBe('down');
    expect(up.volatility).toBeDefined();
    expect(['strong', 'moderate', 'weak']).toContain(up.strength);
    expect(up.confidenceSemantics).toBe('evidence_score_not_calibrated_probability');
    expect(up.higherTimeframe.status).toBe('unavailable');
  });

  it('computes higher-timeframe trend context when completed series are supplied', () => {
    const primary = wave(140, 0.18);
    const primaryLatestTime = primary.at(-1)!.time;
    const higherStartTime = primaryLatestTime - 140 * 14_400;
    const higher = wave(140, 0.3).map((candle, index) => ({
      ...candle,
      time: higherStartTime + index * 14_400,
    })).filter((candle) => candle.time < primaryLatestTime);
    const trend = marketContextEngine.analyze({ ...context(primary), candlesByTimeframe: { '4h': higher } }).result.trend;
    expect(trend.higherTimeframe).toMatchObject({ status: 'available', direction: 'up', alignmentWithPrimary: 'aligned' });
    expect(trend.multiTimeframe).toEqual(expect.arrayContaining([
      expect.objectContaining({ timeframe: '4h', status: 'available', alignmentWithPrimary: 'aligned' }),
    ]));
  });

  it('excludes a higher-timeframe candle that overlaps the primary candle and explains insufficient history', () => {
    const primary = wave(140, 0.18);
    const latestPrimary = primary.at(-1)!;
    const overlappingStart = latestPrimary.time - 3_600;
    const fourHour = wave(50, 0.3).map((candle, index) => ({ ...candle, time: overlappingStart - (49 - index) * 14_400 }));
    const trend = marketContextEngine.analyze({ ...context(primary), candlesByTimeframe: { '4h': fourHour.slice(-1) } }).result.trend;
    expect(trend.higherTimeframe).toMatchObject({ status: 'unavailable' });
    expect(trend.higherTimeframe.status === 'unavailable' && trend.higherTimeframe.reason).toMatch(/complete by the primary candle close/);
    expect(trend.multiTimeframe).toEqual([expect.objectContaining({ timeframe: '4h', status: 'unavailable' })]);
  });

  it('keeps historical trend and SMC POI snapshots unchanged when future HTF data is appended', () => {
    const primary = wave(140, 0.18).map((candle, index) => ({ ...candle, time: 1_700_000_000 + index * 3_600 }));
    const latestPrimary = primary.at(-1)!;
    const higher = wave(60, 0.3).map((candle, index) => ({
      ...candle, time: latestPrimary.time - 60 * 14_400 + index * 14_400,
      closeTime: latestPrimary.time - 60 * 14_400 + (index + 1) * 14_400,
    }));
    const future = { ...higher.at(-1)!, time: latestPrimary.time + 3_600, closeTime: latestPrimary.time + 18_000 };
    const baseContext = { ...context(primary), candlesByTimeframe: { '4h': higher } };
    const withFutureContext = { ...context(primary), candlesByTimeframe: { '4h': [...higher, future] } };

    const trendBeforeFuture = marketContextEngine.analyze(baseContext).result.trend;
    const trendWithFuture = marketContextEngine.analyze(withFutureContext).result.trend;
    expect(trendWithFuture.higherTimeframe).toEqual(trendBeforeFuture.higherTimeframe);
    expect(trendWithFuture.multiTimeframe).toEqual(trendBeforeFuture.multiTimeframe);

    const poiBeforeFuture = liquidityIntelligenceEngine.analyze(baseContext).result.higherTimeframePois;
    const poiWithFuture = liquidityIntelligenceEngine.analyze(withFutureContext).result.higherTimeframePois;
    expect(poiWithFuture).toEqual(poiBeforeFuture);
  });

  it('preserves a directional trend classification during a relative volatility spike', () => {
    const candles = wave(140, 0.18);
    const last = candles.at(-1)!;
    candles[candles.length - 1] = { ...last, high: last.close + 0.25, low: last.low - 9, close: last.close, open: last.close - 0.1 };
    const contextResult = marketContextEngine.analyze(context(candles));
    const trend = contextResult.result.trend;
    const regime = marketRegimeEngine.analyze({ ...context(candles), marketContext: contextResult });
    expect(trend.direction).toBe('up');
    expect(['high', 'extreme']).toContain(trend.volatility);
    expect(regime.result.regime).toBe('trending');
    expect(regime.result.direction).toBe('up');
    expect(regime.result.volatility).toBe(trend.volatility);
  });

  it('separates a repeated stable boundary range from post-range volatility compression', () => {
    const range = wave(150, 0);
    const rangeTrend = marketContextEngine.analyze(context(range)).result.trend;
    expect(rangeTrend.regime).toBe('ranging');

    const contraction = Array.from({ length: 150 }, (_, index) => {
      const amplitude = index < 100 ? 2 : 0.08;
      const close = 100 + Math.sin(index * Math.PI / 6) * amplitude;
      return { time: index * 60, open: close - 0.01, high: close + 0.05, low: close - 0.05, close, volume: 0 };
    });
    const compressed = marketContextEngine.analyze(context(contraction)).result.trend;
    expect(compressed.volatility).toBe('low');
    expect(compressed.regime).toBe('compression');
  });

  it('labels directionless whipsaw behavior volatile without assigning a trend direction', () => {
    const candles = wave(150, 0);
    const last = candles.at(-1)!;
    candles[candles.length - 1] = { ...last, open: 100, close: 100, high: 150, low: 50 };
    const trend = marketContextEngine.analyze(context(candles)).result.trend;
    expect(trend.direction).toBe('neutral');
    expect(trend.volatility).toBe('extreme');
    expect(trend.regime).toBe('volatile');
  });

  it('exposes ADX, +DI, -DI, ADX slope, and efficiency ratio after their warm-up', () => {
    const indicators = indicatorIntelligenceEngine.analyze(context(wave(100, 0.15))).result.latest;
    expect(indicators.adx).toBeDefined();
    expect(indicators.plusDI).toBeDefined();
    expect(indicators.minusDI).toBeDefined();
    expect(indicators.adxSlope).toBeDefined();
    expect(indicators.efficiencyRatio).toBeDefined();
  });

  it('does not emit ADX before a full DX seed and keeps flat directional movement neutral', () => {
    const flat = Array.from({ length: 80 }, (_, index) => ({ time: index * 60, open: 100, high: 101, low: 99, close: 100, volume: 0 }));
    const early = adx(flat.slice(0, 27), 14);
    expect(early.adx.every(Number.isNaN)).toBe(true);
    const mature = adx(flat, 14);
    expect(mature.adx.at(-1)).toBe(0);
    expect(mature.plusDI.at(-1)).toBe(0);
    expect(mature.minusDI.at(-1)).toBe(0);
  });
});
