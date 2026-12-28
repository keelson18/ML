// Run Backtest Kit in an isolated worker so the backend request and queue loops stay responsive.
import { parentPort, workerData } from 'node:worker_threads';
import type { Candle, Timeframe } from '../../../src/lib/types';
import { runBacktestKit } from './backtest-kit-execution';

interface BacktestWorkerInput {
  jobId: string; symbol: string; timeframe: Timeframe; startTime: number; endTime: number; datasetId: string;
  minute: Candle[]; candles: Candle[]; setup: Candle[]; fourHour: Candle[]; daily: Candle[];
  feeRate: number; slippageRate: number; initialEquity: number; riskPercent: number;
  stopAtrMultiple: number; targetR: number; trailingStopEnabled: boolean; timeStopBars: number;
  randomBaseline?: boolean; cancelBuffer: SharedArrayBuffer;
  provider: string; sourceInstrument: string; dataHash: string; codeRevision: string;
  coverage: Record<string, { start: number; end: number; bars: number; warmupBars: number; gaps: number; flatBars: number; volumeProvided: boolean }>;
}

const input = workerData as BacktestWorkerInput;
const cancelFlag = new Int32Array(input.cancelBuffer);

try {
  const outcome = await runBacktestKit({ ...input }, () => Atomics.load(cancelFlag, 0) === 1,
    (progress) => parentPort?.postMessage({ type: 'progress', progress }));
  if (outcome.cancelled) parentPort?.postMessage({ type: 'cancelled' });
  else parentPort?.postMessage({ type: 'completed', result: outcome.result });
} catch (error) {
  const knownError = error instanceof Error && error.message === 'spread_assumption_missing' ? 'spread_assumption_missing' : 'worker_error';
  parentPort?.postMessage({ type: Atomics.load(cancelFlag, 0) === 1 ? 'cancelled' : 'failed',
    errorCode: Atomics.load(cancelFlag, 0) === 1 ? null : knownError });
}
