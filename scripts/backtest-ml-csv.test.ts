import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { baseTimeframeWarmupMs, buildEvaluationWalkForwardSplits, resolveHistoricalCsvBacktestFiles } from './backtest-ml-csv';

describe('historical CSV backtest input adapters', () => {
  const memoryFile = { open: () => Readable.from([]) };

  it('accepts a single in-memory MID stream without requiring a server file path', () => {
    const result = resolveHistoricalCsvBacktestFiles({ side: 'mid' }, { single: memoryFile });
    expect(result.single).toBe(memoryFile);
    expect(result.singleMid).toBe(true);
    expect(result.paired).toBe(false);
  });

  it('preserves the CLI MID file-path adapter when no injected streams are supplied', () => {
    const result = resolveHistoricalCsvBacktestFiles({ side: 'mid', file: './data.csv' });
    expect(result.single).toBeDefined();
    expect(result.singleMid).toBe(true);
    expect(result.paired).toBe(false);
  });

  it('preserves the CLI paired BID/ASK file-path adapter when no injected streams are supplied', () => {
    const result = resolveHistoricalCsvBacktestFiles({
      side: 'bid-ask', 'bid-file': './bid.csv', 'ask-file': './ask.csv',
    });
    expect(result.bid).toBeDefined();
    expect(result.ask).toBeDefined();
    expect(result.paired).toBe(true);
    expect(result.singleMid).toBe(false);
  });

  it('accepts matched in-memory BID and ASK streams', () => {
    const result = resolveHistoricalCsvBacktestFiles(
      { side: 'bid-ask' }, { bid: memoryFile, ask: memoryFile },
    );
    expect(result.bid).toBe(memoryFile);
    expect(result.ask).toBe(memoryFile);
    expect(result.paired).toBe(true);
    expect(result.singleMid).toBe(false);
  });

  it('rejects incomplete or mismatched injected quote inputs', () => {
    expect(resolveHistoricalCsvBacktestFiles({ side: 'bid-ask' }, { bid: memoryFile }).paired).toBe(false);
    expect(resolveHistoricalCsvBacktestFiles({ side: 'mid' }, { bid: memoryFile, ask: memoryFile }).singleMid).toBe(false);
    expect(resolveHistoricalCsvBacktestFiles({ side: 'bid-ask' }, { single: memoryFile }).paired).toBe(false);
  });
});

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
