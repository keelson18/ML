import { describe, expect, it } from 'vitest';
import type { Candle, Timeframe } from '../../../src/lib/types';
import { assembleHigherTimeframeCandles, requiredHigherTimeframes } from './analysis-context';

function candle(time: number): Candle { return { time, open: 1, high: 2, low: 1, close: 2, volume: 1 }; }

describe('market intelligence analysis context', () => {
  it('requests only configured decision timeframes above the scan timeframe', () => {
    expect(requiredHigherTimeframes('15m', ['5m', '15m', '1h', '4h', '1d'])).toEqual(['1h', '4h', '1d']);
    expect(requiredHigherTimeframes('4h', ['1h', '4h', '1d'])).toEqual(['1d']);
    expect(requiredHigherTimeframes('1d', ['1h', '4h', '1d'])).toEqual([]);
  });

  it('includes closed candles only and omits missing series', () => {
    const now = Date.UTC(2026, 0, 2);
    const currentHour = Math.floor(now / 3_600_000) * 3_600;
    const result = assembleHigherTimeframeCandles({
      '1h': [candle(currentHour - 7_200), candle(currentHour)],
      '4h': [],
    }, '15m', ['1h', '4h', '1d'] as Timeframe[], now);
    expect(result['1h']).toEqual([candle(currentHour - 7_200)]);
    expect(result['4h']).toBeUndefined();
    expect(result['1d']).toBeUndefined();
  });
});
