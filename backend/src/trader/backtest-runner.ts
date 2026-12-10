// Claim, validate, and execute one authenticated backtest job at a time per backend process.
import { createHash } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import type { Candle, Timeframe } from '../../../src/lib/types';
import { getMarket } from '../../../src/lib/markets';
import { getSupabaseClient } from '../db';
import { ProviderHistoricalDataSource, type HistoricalDataResult, type HistoricalDataSource } from './historical-data-source';
import { traderConfig } from './config';
import { candleSeconds, selectClosedCandles } from './candle-math';

const LEASE_MS = 120_000;
const RUN_TIMEOUT_MS = 600_000;
const HISTORY_WARMUP_MS = 100 * 86_400_000;
const REQUIRED_WARMUP = 50;
type BacktestRequest = { symbol: string; timeframe: '15m'; start: string; end: string; feeRate: number; slippageRate: number;
  initialEquity: number; riskPercent: number; stopAtrMultiple: number; targetR: number; trailingStopEnabled: boolean; timeStopBars: number; randomBaseline: boolean };
type ClaimedRun = { id: string; worker_token: string; user_id: string; request: BacktestRequest };

function closed(candles: Candle[], timeframe: Timeframe): Candle[] {
  return selectClosedCandles(candles, timeframe, Date.now(), traderConfig.CLOSE_GRACE_MS);
}

function requireCovered(series: HistoricalDataResult, start: number, end: number): Candle[] {
  const bars = closed(series.candles, series.timeframe);
  const startIndex = bars.findIndex((bar) => bar.time >= start);
  const last = bars.at(-1);
  if (startIndex < REQUIRED_WARMUP || !last || (last.closeTime ?? last.time + candleSeconds(series.timeframe, last.time)) < end) {
    throw new Error('insufficient_history');
  }
  return bars;
}

async function updateRun(run: ClaimedRun, fields: { progress: number; status?: 'running' | 'completed' | 'failed' | 'cancelled'; result?: unknown; errorCode?: string | null }) {
  const { data, error } = await getSupabaseClient().rpc('update_backtest_run', {
    p_id: run.id, p_worker_token: run.worker_token, p_lease_ms: LEASE_MS, p_progress: fields.progress,
    p_status: fields.status ?? 'running', p_result: fields.result ?? null, p_error_code: fields.errorCode ?? null,
  });
  if (error) throw new Error('Backtest job state could not be updated.');
  return data === true;
}

async function cancellationRequested(runId: string, workerToken: string): Promise<boolean> {
  const { data, error } = await getSupabaseClient().from('backtest_runs')
    .select('cancellation_requested').eq('id', runId).eq('worker_token', workerToken).maybeSingle();
  if (error) throw new Error('Backtest cancellation state could not be checked.');
  return Boolean(data?.cancellation_requested);
}

async function cacheCandles(userId: string, series: HistoricalDataResult): Promise<void> {
  // Persist closed OHLCV in bounded batches, keyed by the exact provider data hash and owner.
  const candleHash = createHash('sha256').update(JSON.stringify(series.candles.map(({ time, open, high, low, close, volume }) =>
    [time, open, high, low, close, volume]))).digest('hex');
  const rows = series.candles.map((candle) => ({ user_id: userId, provider: series.provider,
    source_instrument: series.sourceInstrument, timeframe: series.timeframe, data_hash: candleHash,
    candle_time: candle.time, open: candle.open, high: candle.high, low: candle.low, close: candle.close, volume: candle.volume }));
  for (let offset = 0; offset < rows.length; offset += 500) {
    const { error } = await getSupabaseClient().from('backtest_candle_cache').upsert(rows.slice(offset, offset + 500), {
      onConflict: 'user_id,provider,source_instrument,timeframe,data_hash,candle_time', ignoreDuplicates: true,
    });
    if (error) throw new Error('data_unavailable');
  }
}

async function runJob(run: ClaimedRun, log: (message: string, detail?: unknown) => void, dataSource: HistoricalDataSource): Promise<void> {
  const request = run.request;
  const start = Date.parse(request.start);
  const end = Date.parse(request.end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) throw new Error('data_unavailable');
  const market = getMarket(request.symbol);
  if (!market?.isActive) throw new Error('data_unavailable');
  await updateRun(run, { progress: 1 });
  // Backtest Kit watches exits on 1m candles while evaluating plans on the canonical 15m series.
  const timeframes: Timeframe[] = ['1m', '15m', '1h', '4h', '1d'];
  const historyStart = start - HISTORY_WARMUP_MS;
  let series: HistoricalDataResult[];
  try { series = await Promise.all(timeframes.map((timeframe) => dataSource.load({ symbol: request.symbol, timeframe, startMs: historyStart, endMs: end }))); }
  catch { throw new Error('data_unavailable'); }
  const candlesByTimeframe = new Map(timeframes.map((timeframe, index) => [timeframe, requireCovered(series[index]!, start / 1000, end / 1000)]));
  const triggerCandles = candlesByTimeframe.get('15m')!;
  const minuteCandles = candlesByTimeframe.get('1m')!;
  const warmTriggerStart = triggerCandles.findIndex((bar) => bar.time >= start / 1000);
  const replayCandles = triggerCandles.filter((bar) => bar.time >= start / 1000 && bar.time < end / 1000);
  if (warmTriggerStart < REQUIRED_WARMUP || replayCandles.length === 0) throw new Error('insufficient_history');
  // Avoid copying high-volume 1m execution data into the shared candle cache.
  for (const value of series.filter((item) => item.timeframe !== '1m')) {
    if (value.provider !== 'manual-csv-local') await cacheCandles(run.user_id, value);
  }
  await updateRun(run, { progress: 5 });
  const dataHash = createHash('sha256').update(timeframes.map((timeframe) => series[timeframes.indexOf(timeframe)]!.dataHash).join(':')).digest('hex');
  const coverage = Object.fromEntries(timeframes.map((timeframe) => {
    const bars = candlesByTimeframe.get(timeframe)!;
    return [timeframe, { start: bars[0]!.time, end: bars.at(-1)!.time + candleSeconds(timeframe, bars.at(-1)!.time),
      bars: bars.length, warmupBars: bars.filter((bar) => bar.time < start / 1000).length, ...series[timeframes.indexOf(timeframe)]!.quality }];
  }));
  const cancelBuffer = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
  const worker = new Worker(new URL('./backtest-worker.ts', import.meta.url), {
    execArgv: ['--import', 'tsx'], resourceLimits: { maxOldGenerationSizeMb: 512 },
    workerData: { jobId: run.id, symbol: request.symbol, timeframe: request.timeframe, startTime: start / 1000, endTime: end / 1000,
      datasetId: createHash('sha256').update(`${request.symbol}:${request.timeframe}:${start}:${end}:${dataHash}`).digest('hex'),
      minute: minuteCandles, candles: triggerCandles, setup: candlesByTimeframe.get('1h'), fourHour: candlesByTimeframe.get('4h'),
      daily: candlesByTimeframe.get('1d'), feeRate: request.feeRate, slippageRate: request.slippageRate,
      initialEquity: request.initialEquity ?? traderConfig.TRADER_STARTING_EQUITY,
      riskPercent: request.riskPercent ?? traderConfig.RISK_PER_TRADE_PCT,
      stopAtrMultiple: request.stopAtrMultiple ?? 1, targetR: request.targetR ?? traderConfig.MIN_RR,
      trailingStopEnabled: request.trailingStopEnabled ?? true, timeStopBars: request.timeStopBars ?? traderConfig.TIME_STOP_BARS,
      randomBaseline: request.randomBaseline ?? false,
      cancelBuffer, provider: series[1]!.provider, sourceInstrument: series[1]!.sourceInstrument,
      dataHash, codeRevision: process.env.CODE_REVISION ?? 'local-unversioned', coverage },
  });
  const cancelFlag = new Int32Array(cancelBuffer);
  const startedAt = Date.now();
  let lastProgressPercent = 5;
  let lastLeaseRenewAt = startedAt;
  let completed = false;
  const interval = setInterval(() => {
    void (async () => {
      if (Date.now() - startedAt > RUN_TIMEOUT_MS) { worker.terminate(); return; }
      if (await cancellationRequested(run.id, run.worker_token)) Atomics.store(cancelFlag, 0, 1);
      if (Date.now() - lastLeaseRenewAt >= 30_000) {
        lastProgressPercent = Math.max(lastProgressPercent,
          Math.min(95, 5 + Math.floor(((Date.now() - startedAt) / RUN_TIMEOUT_MS) * 90)));
        await updateRun(run, { progress: lastProgressPercent });
        lastLeaseRenewAt = Date.now();
      }
    })().catch((error: unknown) => log('Backtest worker heartbeat failed.', error instanceof Error ? error.message : 'unknown'));
  }, 1000);
  try {
    const outcome = await new Promise<{ type: string; result?: unknown; errorCode?: string }>((resolve, reject) => {
      const timeout = setTimeout(() => { void worker.terminate(); reject(new Error('worker_timeout')); }, RUN_TIMEOUT_MS);
      worker.on('message', (message: { type: string; result?: unknown; errorCode?: string; progress?: number }) => {
        if (message.type === 'completed' || message.type === 'cancelled' || message.type === 'failed') {
          clearTimeout(timeout);
          resolve(message);
        }
      });
      worker.once('error', (error) => { clearTimeout(timeout); reject(error); });
      worker.once('exit', (code) => {
        if (!completed && code !== 0) { clearTimeout(timeout); reject(new Error('worker_error')); }
      });
      worker.on('message', (message: { type: string; progress?: number }) => {
        if (message.type === 'progress' && message.progress !== undefined) {
          const progress = message.progress;
          if (progress > lastProgressPercent) {
            void updateRun(run, { progress: Math.min(95, progress) });
            lastProgressPercent = progress;
          }
        }
      });
    });
    completed = true;
    if (outcome.type === 'completed') await updateRun(run, { progress: 100, status: 'completed', result: outcome.result });
    else await updateRun(run, { progress: 100, status: outcome.type === 'cancelled' ? 'cancelled' : 'failed', errorCode: outcome.errorCode ?? null });
  } finally {
    clearInterval(interval);
    if (!completed) await worker.terminate();
  }
}

export class BacktestRunner {
  private timer: NodeJS.Timeout | undefined;
  private busy = false;
  private stopped = true;
  private failureCount = 0;
  constructor(private readonly log: (message: string, detail?: unknown) => void,
    private readonly dataSource: HistoricalDataSource = new ProviderHistoricalDataSource()) {}

  // Polling uses a fenced database lease so multiple backend replicas cannot claim one job.
  start(): void {
    if (this.timer) return;
    this.stopped = false;
    void this.tick();
  }

  stop(): void { this.stopped = true; if (this.timer) clearTimeout(this.timer); this.timer = undefined; }

  private schedule(delayMs: number): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => { this.timer = undefined; void this.tick(); }, delayMs);
  }

  private async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const { data, error } = await getSupabaseClient().rpc('claim_backtest_run', { p_lease_ms: LEASE_MS });
      if (error) {
        this.failureCount += 1;
        this.log('Backtest queue claim failed.', error.code);
        return;
      }
      this.failureCount = 0;
      const run = Array.isArray(data) ? data[0] as ClaimedRun | undefined : undefined;
      if (!run) return;
      await updateRun(run, { progress: 0 });
      try { await runJob(run, this.log, this.dataSource); }
      catch (error) {
        const code = error instanceof Error && ['data_unavailable', 'insufficient_history', 'worker_timeout'].includes(error.message)
          ? error.message : 'worker_error';
        this.log('Backtest run failed.', { runId: run.id, code });
        await updateRun(run, { progress: 100, status: 'failed', errorCode: code });
      }
    } catch (error) { this.log('Backtest runner cycle failed.', error instanceof Error ? error.message : 'unknown'); }
    finally {
      this.busy = false;
      this.schedule(this.failureCount ? Math.min(30_000, 1000 * 2 ** Math.min(this.failureCount, 5)) : 1000);
    }
  }
}
