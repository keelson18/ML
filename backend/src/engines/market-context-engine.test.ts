import { describe, expect, it } from 'vitest';
import type { Candle } from '../../../src/lib/types';
import { marketContextEngine } from './market-context-engine';

function directionalCandles(direction: 'up' | 'down'): Candle[] {
  const latestClosedHour = Math.floor(Date.now() / 3_600_000) * 3_600 - 3_600;
  return Array.from({ length: 260 }, (_, index) => {
    const trend = direction === 'up' ? 100 + index * 0.2 : 200 - index * 0.2;
    const close = trend + Math.sin(index * 0.7) * 0.12;
    const previous = direction === 'up' ? 100 + Math.max(0, index - 1) * 0.2 : 200 - Math.max(0, index - 1) * 0.2;
    const open = previous + Math.sin(Math.max(0, index - 1) * 0.7) * 0.12;
    return {
      time: latestClosedHour - (259 - index) * 3_600,
      open,
      high: Math.max(open, close) + 0.3,
      low: Math.min(open, close) - 0.3,
      close,
      volume: 1_000 + (index % 11) * 10,
    };
  });
}

describe('crypto market trend ensemble', () => {
  it.each(['BTCUSD', 'ETHUSD', 'SOLUSD', 'XRPUSD'])(
    'recognises synthetic bullish and bearish directional structure for %s',
    (symbol) => {
      for (const direction of ['up', 'down'] as const) {
        const result = marketContextEngine.analyze({
          inputContextId: `trend-fixture:${symbol}:${direction}`,
          symbol,
          timeframe: '1h',
          candles: directionalCandles(direction),
          observedAt: Math.floor(Date.now() / 1000),
          dataState: 'ready',
          candleClosure: 'verified_closed',
          dataSource: { provider: 'binanceus', fetchedAt: Date.now(), datasetId: `fixture:${symbol}`, marketType: 'crypto' },
        });
        expect(result.result.trend.direction).toBe(direction);
        expect(result.result.trend.directionScore).not.toBeNull();
        expect(result.result.trend.reasons.length).toBeGreaterThan(0);
      }
    },
  );

  it('does not label flat crypto candles as a directional trend', () => {
    const latestClosedHour = Math.floor(Date.now() / 3_600_000) * 3_600 - 3_600;
    const candles = Array.from({ length: 260 }, (_, index) => ({
      time: latestClosedHour - (259 - index) * 3_600,
      open: 100, high: 100.2, low: 99.8, close: 100, volume: 1_000,
    }));
    const result = marketContextEngine.analyze({
      inputContextId: 'flat-crypto-fixture',
      symbol: 'BTCUSD',
      timeframe: '1h',
      candles,
      dataState: 'ready',
      candleClosure: 'verified_closed',
      dataSource: { provider: 'binanceus', fetchedAt: Date.now(), datasetId: 'flat-fixture', marketType: 'crypto' },
    });
    expect(result.result.trend.direction).toBe('neutral');
  });
});
