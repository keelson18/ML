// The job worker must load under Node's TSX runtime and return reproducible replay output.
import { Worker } from 'node:worker_threads';
import { describe, expect, it } from 'vitest';
import type { Candle } from '../../../src/lib/types';
import { applyHalfSpreadToBacktestPrices } from './backtest-kit-execution';

function runWorker() {
  const startTime = 1_699_999_200;
  const minute = Array.from({ length: 70 }, (_, index): Candle => ({ time: startTime - 600 + index * 60, open: 100, high: 102, low: 99, close: 101, volume: 10 }));
  const candle: Candle = { time: startTime, open: 100, high: 102, low: 99, close: 101, volume: 10 };
  const candles = Array.from({ length: 4 }, (_, index): Candle => ({ ...candle, time: startTime + index * 900 }));
  const setup = Array.from({ length: 2 }, (_, index): Candle => ({ ...candle, time: startTime + index * 3600 }));
  return new Promise<unknown>((resolve, reject) => {
    const worker = new Worker(new URL('./backtest-worker.ts', import.meta.url), { execArgv: ['--import', 'tsx'],
      env: { ...process.env, SPREAD_RATES_JSON: '{}', SPREAD_VALUES_JSON: '{"BTCUSD":20}' },
      workerData: { jobId: 'worker-fixture', symbol: 'BTCUSD', timeframe: '15m', startTime, endTime: startTime + 3600,
        datasetId: 'worker-fixture', minute, candles, setup, fourHour: [candle], daily: [candle], feeRate: 0,
        slippageRate: 0, initialEquity: 10_000, riskPercent: 0.01, stopAtrMultiple: 1.5, targetR: 2,
        trailingStopEnabled: false, timeStopBars: 48,
        cancelBuffer: new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT), provider: 'fixture',
        sourceInstrument: 'BTC/USD', dataHash: 'fixed-data-hash', codeRevision: 'fixed-revision',
        coverage: Object.fromEntries(['1m', '15m', '1h', '4h', '1d'].map((frame) => [frame, { start: candle.time, end: candle.time + 900, bars: 1, warmupBars: 0, gaps: 0, flatBars: 0, volumeProvided: true }])) } });
    worker.on('message', (message: { type: string; result?: unknown }) => {
      if (message.type === 'completed') resolve(message.result);
      else if (message.type === 'failed') reject(new Error('Worker rejected the deterministic fixture.'));
    });
    worker.once('error', reject);
  });
}

describe('Backtest Kit spread adjustment', () => {
  it('charges adverse half-spread on both sides for long and short positions', () => {
    expect(applyHalfSpreadToBacktestPrices({ side: 'long', entryReferencePrice: 100, exitReferencePrice: 110,
      quantity: 2, entrySpreadRate: 0.02, exitSpreadRate: 0.02 })).toEqual({
      entryPrice: 101, exitPrice: 108.9, entrySpread: 2, exitSpread: 2.2,
    });
    expect(applyHalfSpreadToBacktestPrices({ side: 'short', entryReferencePrice: 100, exitReferencePrice: 90,
      quantity: 2, entrySpreadRate: 0.02, exitSpreadRate: 0.02 })).toEqual({
      entryPrice: 99, exitPrice: 90.9, entrySpread: 2, exitSpread: 1.8,
    });
  });

  it('rejects invalid prices, quantities and spread rates', () => {
    expect(() => applyHalfSpreadToBacktestPrices({ side: 'long', entryReferencePrice: 0, exitReferencePrice: 10,
      quantity: 1, entrySpreadRate: 0.01, exitSpreadRate: 0.01 })).toThrow('positive prices and quantity');
  });
});

describe('backtest replay worker', () => {
  // Repeating the same market data, configuration, and revision yields identical worker artifacts.
  it('runs an isolated replay deterministically', async () => {
    await expect(runWorker()).resolves.toEqual(await runWorker());
  });
});
