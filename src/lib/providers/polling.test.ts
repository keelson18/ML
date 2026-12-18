import { describe, expect, it } from 'vitest';
import type { Candle } from '../types';
import { emitLatestCandle, marketDataPollingIntervalMs, shouldEmitLatestCandle } from './client';
import { getNewlyClosedCandles } from './polling';

// Keeps fixtures small while making candle timestamps explicit.
function candle(time: number): Candle {
  return { time, open: 1, high: 1, low: 1, close: 1, volume: 1 };
}

describe('getNewlyClosedCandles', () => {
  it('does not close candles on the first poll', () => {
    expect(getNewlyClosedCandles([candle(100), candle(200)], undefined)).toEqual([]);
  });

  it('closes the previously observed candle on a one-candle advance', () => {
    expect(getNewlyClosedCandles([candle(100), candle(200), candle(300)], 200)).toEqual([candle(200)]);
  });

  it('closes all observed candles after missed polls', () => {
    expect(getNewlyClosedCandles([candle(100), candle(200), candle(300), candle(400)], 100)).toEqual([
      candle(100), candle(200), candle(300),
    ]);
  });

  it('does not close anything when the latest candle has not advanced', () => {
    expect(getNewlyClosedCandles([candle(100), candle(200)], 200)).toEqual([]);
  });
});

describe('shouldEmitLatestCandle', () => {
  it('emits the latest candle only when a new bar arrived', () => {
    expect(shouldEmitLatestCandle(undefined, 100)).toBe(true);
    expect(shouldEmitLatestCandle(100, 200)).toBe(true);
    expect(shouldEmitLatestCandle(200, 200)).toBe(false);
  });

  // Ensure in-progress price and volume changes are emitted without closing the candle.
  it('emits a forming candle again only when its OHLCV changes', () => {
    const original = candle(100);
    expect(shouldEmitLatestCandle(100, 100, original, { ...original, close: 2, high: 2 })).toBe(true);
    expect(shouldEmitLatestCandle(100, 100, original, original)).toBe(false);
    expect(shouldEmitLatestCandle(100, 100, original, { ...original, volume: 2 })).toBe(true);
    expect(shouldEmitLatestCandle(100, 200, original, candle(200))).toBe(true);
  });

  // Verify forming updates use the explicit closed=false boundary consumed by the Dashboard.
  it('delivers changed current bars as forming candles', () => {
    const original = candle(100);
    const next = { ...original, high: 2, close: 2 };
    const updates: Array<{ candle: Candle; closed: boolean }> = [];
    const emitted = emitLatestCandle(100, original, next, (value, closed) => updates.push({ candle: value, closed }));
    expect(emitted).toEqual(next);
    expect(updates).toEqual([{ candle: next, closed: false }]);
  });
});

describe('stream reconciliation polling', () => {
  it('uses frequent polling for fallback mode and slow reconciliation for a live stream', () => {
    expect(marketDataPollingIntervalMs('binanceus', false)).toBe(30_000);
    expect(marketDataPollingIntervalMs('binanceus', true)).toBe(300_000);
  });
});
