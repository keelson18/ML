// Execute deterministic replay away from the HTTP and polling event loop.
import { parentPort, workerData } from 'node:worker_threads';
import type { Candle, Timeframe } from '../../../src/lib/types';
import { createTradePlan } from './planner';
import { replayClosedCandles, ReplayCancelledError } from './replay';
import { candleSeconds } from './candle-math';
import { runResearchReplay } from './research-run';

interface ReplayWorkerInput {
  symbol: string; timeframe: Timeframe; startTime: number; endTime: number; datasetId: string;
  candles: Candle[]; setup: Candle[]; fourHour: Candle[]; daily: Candle[];
  feeRate: number; slippageRate: number; initialEquity: number; riskPercent: number;
  stopAtrMultiple: number; targetR: number; trailingStopEnabled: boolean; timeStopBars: number; cancelBuffer: SharedArrayBuffer;
  randomBaseline?: boolean;
  provider: string; sourceInstrument: string; dataHash: string; codeRevision: string;
  coverage: Record<string, { start: number; end: number; bars: number; warmupBars: number; gaps: number; flatBars: number; volumeProvided: boolean }>;
}

const input = workerData as ReplayWorkerInput;
const cancelFlag = new Int32Array(input.cancelBuffer);
let lastSetupTime = -1;
const replayCandles = input.candles.filter((candle) => candle.time >= input.startTime && candle.time < input.endTime);
function runRandomBaseline() {
  const rangeStart = replayCandles[0]?.time; const rangeEnd = replayCandles.at(-1)?.time;
  if (rangeStart === undefined || rangeEnd === undefined || rangeEnd - rangeStart < 1800 || input.setup.length < 1
    || input.fourHour.length < 1 || input.daily.length < 1) return { runs: 20, returnPct: null, maxDrawdownPct: null,
      positionsPerRun: null, unavailableReason: 'Not enough closed multi-timeframe history for a random-entry comparison.' };
  const splitTime = input.startTime + (input.endTime - input.startTime) / 2;
  const testStartIndex = input.candles.findIndex((candle) => candle.time >= splitTime);
  if (testStartIndex < 2 || testStartIndex >= input.candles.length - 1) return { runs: 20, returnPct: null,
    maxDrawdownPct: null, positionsPerRun: null, unavailableReason: 'The selected range is too short for a random-entry comparison.' };
  try {
    // Use a fixed small seeded sample and the same paper replay, sizing, exit, and cost configuration.
    const baseline = runResearchReplay({ symbol: input.symbol, triggerTimeframe: input.timeframe,
      series: [
        { timeframe: input.timeframe, provider: input.provider, dataVersion: input.dataHash, fetchedAt: 0, candles: input.candles },
        { timeframe: '1h', provider: input.provider, dataVersion: input.dataHash, fetchedAt: 0, candles: input.setup },
        { timeframe: '4h', provider: input.provider, dataVersion: input.dataHash, fetchedAt: 0, candles: input.fourHour },
        { timeframe: '1d', provider: input.provider, dataVersion: input.dataHash, fetchedAt: 0, candles: input.daily },
      ], trainingEndIndex: testStartIndex - 1, testStartIndex,
      // This historical study is registered now, so it cannot be treated as pre-registered forward evidence.
      experimentCreatedAt: new Date().toISOString(), feeRate: input.feeRate,
      slippageRate: input.slippageRate, codeRevision: input.codeRevision, randomRuns: 20,
      initialEquity: input.initialEquity, riskPercent: input.riskPercent, stopAtrMultiple: input.stopAtrMultiple,
      targetR: input.targetR, trailingStopEnabled: input.trailingStopEnabled, timeStopBars: input.timeStopBars,
      shouldCancel: () => Atomics.load(cancelFlag, 0) === 1 });
    return { runs: baseline.baselines.randomRuns, returnPct: baseline.baselines.randomEntryReturnPct,
      maxDrawdownPct: baseline.baselines.randomEntryMaxDrawdownPct,
      positionsPerRun: baseline.baselines.randomEntryPositionsPerRun,
      unavailableReason: baseline.baselines.randomEntryReturnPct === null ? 'No valid randomized entries produced complete marked runs.' : null };
  } catch {
    if (Atomics.load(cancelFlag, 0) === 1) throw new ReplayCancelledError();
    return { runs: 20, returnPct: null, maxDrawdownPct: null, positionsPerRun: null,
      unavailableReason: 'The selected data could not support a complete random-entry comparison.' };
  }
}
try {
  // Build each plan only from higher-timeframe candles that had closed by this trigger bar.
  const replay = replayClosedCandles({
    symbol: input.symbol, timeframe: input.timeframe,
    candles: replayCandles,
    invalidationCandles: input.fourHour, datasetId: input.datasetId,
    // Historical backtests execute the replay; deployment shadow-mode must not suppress paper fills here.
    shadowMode: false,
    config: { feeRate: input.feeRate, slippageRate: input.slippageRate, initialEquity: input.initialEquity,
      riskPercent: input.riskPercent, stopAtrMultiple: input.stopAtrMultiple, targetR: input.targetR,
      trailingStopEnabled: input.trailingStopEnabled, timeStopBars: input.timeStopBars },
    engineVersions: { planner: 'trend-pullback-v1', replay: 'paper-replay-v2', codeRevision: input.codeRevision },
    shouldCancel: () => Atomics.load(cancelFlag, 0) === 1,
    onProgress: (completedBars, totalBars) => parentPort?.postMessage({ type: 'progress', completedBars, totalBars }),
    plansAt: (triggerCandles) => {
      const trigger = triggerCandles.at(-1);
      if (!trigger) return [];
      const triggerClose = trigger.time + candleSeconds(input.timeframe, trigger.time);
      const setup = input.setup.filter((bar) => (bar.closeTime ?? bar.time + candleSeconds('1h', bar.time)) <= triggerClose);
      const latestSetup = setup.at(-1);
      if (!latestSetup || latestSetup.time === lastSetupTime) return [];
      lastSetupTime = latestSetup.time;
      const closedFourHour = input.fourHour.filter((bar) => (bar.closeTime ?? bar.time + candleSeconds('4h', bar.time)) <= triggerClose);
      const closedDaily = input.daily.filter((bar) => (bar.closeTime ?? bar.time + candleSeconds('1d', bar.time)) <= triggerClose);
      const result = createTradePlan({ accountId: 'backtest', symbol: input.symbol,
        htfCandles: { '4h': closedFourHour, '1d': closedDaily }, setupCandles: setup,
        triggerCandles, triggerTimeframe: input.timeframe, datasetId: input.datasetId, asOf: triggerClose * 1000,
        stopAtrMultiple: input.stopAtrMultiple, targetR: input.targetR });
      return result.plan ? [result.plan] : [];
    },
  });
  const randomBaseline = input.randomBaseline ? runRandomBaseline() : null;
  parentPort?.postMessage({ type: 'completed', result: {
    ...replay,
    ...(randomBaseline ? { randomBaseline } : {}),
    source: { provider: input.provider, sourceInstrument: input.sourceInstrument, dataHash: input.dataHash,
      codeRevision: input.codeRevision, range: { start: input.startTime, end: input.endTime },
      coverage: input.coverage, barsTested: replay.barsProcessed, priceCandles: replayCandles },
  } });
} catch (error) {
  parentPort?.postMessage({ type: error instanceof ReplayCancelledError ? 'cancelled' : 'failed',
    errorCode: error instanceof ReplayCancelledError ? null : 'worker_error' });
}
