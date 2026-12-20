import { describe, expect, it } from 'vitest';
import type { Candle } from '../types';
import { runBacktest } from './engine';

function candles(count: number): Candle[] {
  return Array.from({ length: count }, (_, index) => ({
    time: index * 60,
    open: index === 61 ? 100 : 100,
    high: index === 62 ? 111 : 101,
    low: 99,
    close: index === 62 ? 110 : 100,
    volume: 100,
  }));
}

describe('backtest execution costs', () => {
  it('charges entry and exit fees on their respective executed notionals', () => {
    const result = runBacktest(candles(63), () => [{
      strategy: 'test', side: 'buy', confidence: 1, reason: 'test signal',
    }], 10_000, 1, 0.001, 0);
    expect(result.trades).toHaveLength(1);
    // 100 units * (100 entry + 110 exit) * 0.1% = 21 in fees.
    expect(result.trades[0]!.pnl).toBeCloseTo(979, 8);
  });

  it('rejects fee and slippage rates outside the supported range', () => {
    expect(() => runBacktest(candles(63), () => [], 10_000, 1, -0.01, 0)).toThrow(/Fee and slippage/);
    expect(() => runBacktest(candles(63), () => [], 10_000, 1, 0.001, 1)).toThrow(/Fee and slippage/);
  });
});
