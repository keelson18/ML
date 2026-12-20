import { describe, expect, it } from 'vitest';
import type { Candle } from './types';
import { calculatePremiumDiscountZones, detectFVGs, detectLiquiditySweeps, detectLiquidityZones, detectOrderBlocks } from './smc';

function wave(count: number, drift = 0): Candle[] {
  return Array.from({ length: count }, (_, index) => {
    const close = 100 + drift * index + Math.sin(index * Math.PI / 6) * 2;
    return { time: index * 60, open: close - 0.1, high: close + 0.25, low: close - 0.25, close, volume: 100 };
  });
}

describe('SMC detector contracts', () => {
  it('does not invent order blocks without a confirmed structural break and displacement', () => {
    expect(detectOrderBlocks(wave(60))).toEqual([]);
  });

  it('confirms an order block only after ATR-sized displacement closes through prior structure', () => {
    const candles = wave(60);
    const priorHigh = Math.max(...candles.slice(-30).map((candle) => candle.high));
    const sourceTime = candles.at(-1)!.time + 60;
    candles.push({ time: sourceTime, open: priorHigh - 0.1, high: priorHigh + 0.1, low: priorHigh - 0.5, close: priorHigh - 0.3, volume: 100 });
    candles.push({ time: sourceTime + 60, open: priorHigh - 0.25, high: priorHigh + 1.3, low: priorHigh - 0.3, close: priorHigh + 1.1, volume: 100 });
    const blocks = detectOrderBlocks(candles, { symbol: 'TESTUSD', timeframe: '5m' });
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ type: 'bullish', time: sourceTime, confirmedAt: sourceTime + 60, lifecycle: 'active', isBreaker: false });
    expect(blocks[0]!.id).toContain('TESTUSD/5m/ob:bullish');
    expect(blocks[0]!.quality.components.displacement).toBeGreaterThan(0);
  });

  it('uses the three-candle wick definition and reports partial fill and midpoint lifecycle', () => {
    const candles = wave(20);
    const first = candles.at(-1)!;
    const firstHigh = first.high;
    const middleTime = first.time + 60;
    candles.push({ time: middleTime, open: firstHigh - 0.1, high: firstHigh + 1.2, low: firstHigh - 0.1, close: firstHigh + 1.1, volume: 100 });
    candles.push({ time: middleTime + 60, open: firstHigh + 1.2, high: firstHigh + 1.4, low: firstHigh + 1.0, close: firstHigh + 1.3, volume: 100 });
    candles.push({ time: middleTime + 120, open: firstHigh + 1.25, high: firstHigh + 1.3, low: firstHigh + 0.4, close: firstHigh + 0.9, volume: 100 });
    const gap = detectFVGs(candles, { symbol: 'TESTUSD', timeframe: '15m' }).find((item) => item.time === middleTime);
    expect(gap).toBeDefined();
    expect(gap!.bottom).toBe(firstHigh);
    expect(gap!.top).toBeGreaterThan(gap!.bottom);
    expect(gap!.lifecycle).toBe('partially_mitigated');
    expect(gap!.midpointReached).toBe(true);
    expect(gap!.sourceCandleTimes).toEqual([first.time, middleTime, middleTime + 60]);
  });

  it('clusters near-equal confirmed pivots and gives the pool a stable identity as new bars arrive', () => {
    const candles = wave(60);
    const zones = detectLiquidityZones(candles, 40, { symbol: 'TESTUSD', timeframe: '1h' });
    const highPool = zones.find((zone) => zone.type === 'above_highs' && zone.touches > 1);
    expect(highPool).toBeDefined();
    const extended = [...candles, { ...candles.at(-1)!, time: candles.at(-1)!.time + 60 }];
    expect(detectLiquidityZones(extended, 40, { symbol: 'TESTUSD', timeframe: '1h' }).some((zone) => zone.id === highPool!.id)).toBe(true);
  });

  it('records a reclaim as a liquidity sweep and keeps follow-through separate', () => {
    const candles = wave(60);
    const zones = detectLiquidityZones(candles, 50);
    const pool = zones.find((zone) => zone.type === 'above_highs' && zone.touches > 1)!;
    const time = candles.at(-1)!.time + 60;
    candles.push({ time, open: pool.price - 0.2, high: pool.high + 0.5, low: pool.price - 0.3, close: pool.price - 0.1, volume: 100 });
    candles.push({ time: time + 60, open: pool.price - 0.1, high: pool.price, low: pool.price - 0.4, close: pool.price - 0.35, volume: 100 });
    const sweep = detectLiquiditySweeps(candles).find((zone) => zone.id === pool.id);
    expect(sweep?.status).toBe('reclaimed');
    expect(sweep?.sweep?.reclaimedAt).toBe(time);
    expect(sweep?.sweep?.followThrough).toBe(true);
  });

  it('classifies price against a selected dealing range instead of defaulting to premium', () => {
    const candles = wave(120);
    const low = candles.at(-1)!;
    candles[candles.length - 1] = { ...low, open: 98.8, high: 99.1, low: 98.4, close: 98.6 };
    const range = calculatePremiumDiscountZones(candles, { timeframe: '4h' });
    expect(range).not.toBeNull();
    expect(range?.type).toBe('discount');
    expect(range?.configVersion).toBe('smc-2.0.0');
  });
});
