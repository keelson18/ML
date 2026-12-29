import { describe, expect, it } from 'vitest';
import { baseTimeframeWarmupMs, buildEvaluationWalkForwardSplits } from './backtest-ml-csv';

describe('historical CSV backtest evaluation window', () => {
  it('loads a generous base-indicator warm-up allowance for intraday and daily bars', () => {
    expect(baseTimeframeWarmupMs('1m')).toBe(200 * 1 * 60_000 * 6);
    // A session-based stock market may produce only one 4h candle per trading day.
    expect(baseTimeframeWarmupMs('4h')).toBe(200 * 240 * 60_000 * 12);
    expect(baseTimeframeWarmupMs('1d')).toBe(200 * 1440 * 60_000 * 2);
  });

  it('keeps pre-start candles as warm-up only and splits evaluation samples relative to the requested start', () => {
    const sampleIndices = Array.from({ length: 95 }, (_, index) => index);
    const evaluationStartIndex = 10;
    const result = buildEvaluationWalkForwardSplits(sampleIndices, evaluationStartIndex, 100, 5);

    expect(result.eligibleRows[0]).toBe(10);
    expect(result.eligibleRows).toHaveLength(85);
    for (const fold of result.folds) {
      for (const row of [...fold.train, ...fold.validation, ...fold.test]) {
        expect(sampleIndices[result.eligibleRows[row]!]).toBeGreaterThanOrEqual(evaluationStartIndex);
      }
    }
    expect(result.folds).toHaveLength(4);
  });

  it('rejects an evaluation start outside the loaded candle range', () => {
    expect(() => buildEvaluationWalkForwardSplits([0, 1, 2], 10, 10, 1)).toThrow(/inside the loaded dataset/);
  });
});
