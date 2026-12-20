import { describe, expect, it } from 'vitest';
import type { Candle } from './types';
import { analyzeMarketStructure } from './market-structure';
import { findSwings } from './indicators';

function wave(count: number, drift = 0): Candle[] {
  return Array.from({ length: count }, (_, index) => {
    const close = 100 + drift * index + Math.sin(index * Math.PI / 6) * 2;
    return { time: index * 60, open: close - 0.1, high: close + 0.25, low: close - 0.25, close, volume: 100 };
  });
}

describe('confirmed market structure', () => {
  it('reports insufficient history as unknown, never as a range', () => {
    const result = analyzeMarketStructure(wave(20));
    expect(result.status).toBe('insufficient');
    expect(result.state).toBe('unknown');
    expect(result.trendStrength).toBe(0);
  });

  it('timestamps a pivot when its right-side confirmation candle arrives', () => {
    const pivots = findSwings(wave(30, 0.1), 2, 2).highs;
    expect(pivots.length).toBeGreaterThan(0);
    expect(pivots[0]!.confirmationIndex).toBe(pivots[0]!.index + 2);
    expect(pivots[0]!.confirmationTime).toBeGreaterThan(pivots[0]!.time);
  });

  it('classifies clear higher highs and higher lows as bullish', () => {
    const result = analyzeMarketStructure(wave(120, 0.18));
    expect(result.status).toBe('ready');
    expect(result.state).toBe('bullish');
    expect(result.highs.every((point) => point.confirmationTime >= point.time)).toBe(true);
  });

  it('classifies clear lower highs and lower lows as bearish', () => {
    const result = analyzeMarketStructure(wave(120, -0.18));
    expect(result.status).toBe('ready');
    expect(result.state).toBe('bearish');
  });

  it('classifies repeated volatility-bounded swing highs and lows as equal liquidity levels', () => {
    const result = analyzeMarketStructure(wave(120));
    expect(result.status).toBe('ready');
    expect(result.events.some((event) => event.type === 'EQH')).toBe(true);
    expect(result.events.some((event) => event.type === 'EQL')).toBe(true);
  });

  it('does not call a wick-only excursion a confirmed break', () => {
    const candles = wave(120);
    const base = analyzeMarketStructure(candles);
    const level = base.highs.at(-1)!.value;
    const last = candles.at(-1)!;
    candles[candles.length - 1] = { ...last, open: level - 0.4, high: level + 3, low: level - 1, close: level - 0.2 };
    const result = analyzeMarketStructure(candles);
    expect(result.lastBreakout).toBeNull();
    expect(result.events.at(-1)?.type).toBe('SWEEP');
    expect(result.events.at(-1)?.lifecycle).toBe('wick_sweep');
  });

  it('requires a completed close beyond a confirmed swing level for BOS', () => {
    const candles = wave(120);
    const base = analyzeMarketStructure(candles);
    const level = base.highs.at(-1)!.value;
    const last = candles.at(-1)!;
    candles[candles.length - 1] = { ...last, open: level + 0.5, high: level + 3, low: level - 0.2, close: level + 2 };
    const result = analyzeMarketStructure(candles);
    expect(result.lastBreakout?.type).toBe('BOS');
    expect(result.lastBreakout?.lifecycle).toBe('confirmed_break');
    expect(result.lastBreakout?.level).toBe(level);
  });

  it('rejects duplicate and malformed candles as invalid data', () => {
    const candles = wave(60);
    candles[10] = { ...candles[10]!, time: candles[9]!.time };
    expect(analyzeMarketStructure(candles).status).toBe('invalid');
  });
});
