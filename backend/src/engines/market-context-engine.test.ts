import { describe, expect, it } from 'vitest';
import type { Candle } from '../../../src/lib/types';
import { marketContextEngine } from './market-context-engine';

function directionalCandles(direction: 'up' | 'down'): Candle[] {
  return Array.from({ length: 260 }, (_, index) => {
    const trend = direction === 'up' ? 100 + index * 0.2 : 200 - index * 0.2;
    const close = trend + Math.sin(index * 0.7) * 0.12;
    const previous = direction === 'up' ? 100 + Math.max(0, index - 1) * 0.2 : 200 - Math.max(0, index - 1) * 0.2;
    const open = previous + Math.sin(Math.max(0, index - 1) * 0.7) * 0.12;
    return {
      time: 1_700_000_000 + index * 3_600,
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
          observedAt: 1_700_000_000,
          dataState: 'ready',
          candleClosure: 'verified_closed',
          dataSource: { provider: 'binanceus', fetchedAt: 1_700_000_000_000, datasetId: `fixture:${symbol}`, marketType: 'crypto' },
        });
        expect(result.result.trend.direction).toBe(direction);
        expect(result.result.trend.directionScore).not.toBeNull();
        expect(result.result.trend.reasons.length).toBeGreaterThan(0);
      }
    },
  );

  it('does not label flat crypto candles as a directional trend', () => {
    const candles = Array.from({ length: 260 }, (_, index) => ({
      time: 1_700_000_000 + index * 3_600,
      open: 100, high: 100.2, low: 99.8, close: 100, volume: 1_000,
    }));
    const result = marketContextEngine.analyze({
      inputContextId: 'flat-crypto-fixture',
      symbol: 'BTCUSD',
      timeframe: '1h',
      candles,
      dataState: 'ready',
      candleClosure: 'verified_closed',
      dataSource: { provider: 'binanceus', fetchedAt: 1_700_000_000_000, datasetId: 'flat-fixture', marketType: 'crypto' },
    });
    expect(result.result.trend.direction).toBe('neutral');
  });
});
