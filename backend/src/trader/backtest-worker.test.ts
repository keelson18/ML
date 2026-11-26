// The job worker must load under Node's TSX runtime and return reproducible replay output.
import { Worker } from 'node:worker_threads';
import { describe, expect, it } from 'vitest';
import type { Candle } from '../../../src/lib/types';

function runWorker() {
  const candle: Candle = { time: 1_700_000_000, open: 100, high: 102, low: 99, close: 101, volume: 10 };
  return new Promise<unknown>((resolve, reject) => {
    const worker = new Worker(new URL('./backtest-worker.ts', import.meta.url), { execArgv: ['--import', 'tsx'],
      workerData: { symbol: 'BTCUSD', timeframe: '15m', startTime: 0, endTime: 1_700_100_000,
        datasetId: 'worker-fixture', candles: [candle], setup: [], fourHour: [], daily: [], feeRate: 0,
        slippageRate: 0, cancelBuffer: new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT), provider: 'fixture',
        sourceInstrument: 'BTC/USD', dataHash: 'fixed-data-hash', codeRevision: 'fixed-revision',
        coverage: { '15m': { start: candle.time, end: candle.time + 900, bars: 1, warmupBars: 0 } } } });
    worker.on('message', (message: { type: string; result?: unknown }) => {
      if (message.type === 'completed') resolve(message.result);
      else if (message.type === 'failed') reject(new Error('Worker rejected the deterministic fixture.'));
    });
    worker.once('error', reject);
  });
}

describe('backtest replay worker', () => {
  // Repeating the same market data, configuration, and revision yields identical worker artifacts.
  it('runs an isolated replay deterministically', async () => {
    await expect(runWorker()).resolves.toEqual(await runWorker());
  });
});
