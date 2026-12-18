import { config } from '../backend/src/config';
import { getBinanceUsMarkets } from '../backend/src/services/binanceUsMarketData';
import { getCanonicalMarketUniverse } from '../src/lib/markets';
import { PROVIDER_CAPABILITIES, providerSupport, supportsTimeframe } from '../src/lib/marketCapabilities';
import { TIMEFRAMES, type Timeframe } from '../src/lib/types';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const intervalMs = Number(process.env.ML_TRAIN_INTERVAL_MS ?? 31_000);
const requestedTimeframes = (process.env.MARKET_ML_TRAIN_TIMEFRAMES ?? '1h,4h,1d')
  .split(',').map((value) => value.trim()).filter(Boolean);
const summary = { attempted: 0, trained: 0, noEdge: 0, failed: 0, skipped: 0 };

function validateConfiguration(): void {
  if (!config.supabaseUrl || !config.supabaseAnonKey) {
    throw new Error('SUPABASE_URL and SUPABASE_ANON_KEY are required.');
  }
  if (config.mlServiceApiKey.trim().length < 32) {
    throw new Error('ML_SERVICE_API_KEY must be at least 32 characters.');
  }
  if (!Number.isFinite(intervalMs) || intervalMs < 30_000) {
    throw new Error('ML_TRAIN_INTERVAL_MS must be at least 30000 because the Edge Function allows two retraining requests per minute.');
  }
  if (!requestedTimeframes.length || requestedTimeframes.some((value) => !TIMEFRAMES.some((item) => item.value === value))) {
    throw new Error('MARKET_ML_TRAIN_TIMEFRAMES contains an unsupported timeframe.');
  }
}

async function discoverMarkets(): Promise<void> {
  try {
    const discovered = await getBinanceUsMarkets();
    console.log(JSON.stringify({ type: 'discovery', provider: 'binanceus', status: 'ok', discoveredUsdSpotMarkets: discovered.length }));
  } catch (error) {
    console.log(JSON.stringify({ type: 'discovery', provider: 'binanceus', status: 'error',
      reason: error instanceof Error ? error.message : 'Binance.US discovery failed.' }));
  }
}

async function retrain(symbol: string, timeframe: Timeframe): Promise<{ ok: boolean; noEdge?: boolean; version?: string; metrics?: unknown; error?: string }> {
  const endpoint = `${config.supabaseUrl.replace(/\/$/, '')}/functions/v1/ml-predict/retrain`;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    let response: Response;
    try {
      response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: config.supabaseAnonKey,
          Authorization: `Bearer ${config.supabaseAnonKey}`, // Gateway JWT only; x-api-key authorizes retraining.
          'x-api-key': config.mlServiceApiKey.trim(),
        },
        body: JSON.stringify({ pair: symbol, timeframe }),
        signal: AbortSignal.timeout(90_000),
      });
    } catch {
      return { ok: false, error: 'ML Edge Function request timed out or was unreachable.' };
    }

    let payload: Record<string, unknown> | null = null;
    try {
      const value: unknown = await response.json();
      if (value && typeof value === 'object' && !Array.isArray(value)) payload = value as Record<string, unknown>;
    } catch { /* Provider error bodies are reported without exposing response secrets. */ }

    if (response.status === 429 && attempt < 3) {
      const retryAfter = Number(response.headers.get('retry-after'));
      await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 + 1000 : intervalMs);
      continue;
    }
    if (!response.ok) {
      return { ok: false, error: typeof payload?.error === 'string' ? payload.error : `Training request failed (${response.status}).` };
    }
    const metrics = payload?.metrics;
    const noEdge = Boolean(metrics && typeof metrics === 'object' && (metrics as Record<string, unknown>).noEdge === true);
    return {
      ok: payload?.ok === true,
      noEdge,
      version: typeof payload?.version === 'string' ? payload.version : undefined,
      metrics,
      error: payload?.ok === true ? undefined : 'Training endpoint did not confirm a successful model artifact.',
    };
  }
  return { ok: false, error: 'ML training rate limit persisted after retries.' };
}

async function main(): Promise<void> {
  validateConfiguration();
  await discoverMarkets();
  const universe = getCanonicalMarketUniverse().filter((market) => market.isActive);
  console.log(JSON.stringify({
    type: 'training-start',
    activeInstruments: universe.length,
    timeframes: requestedTimeframes,
    minimumRequestIntervalMs: intervalMs,
    note: 'Training is rate-limited to at most two requests per minute by the ML Edge Function.',
    startedAt: new Date().toISOString(),
  }));

  const jobs: Array<{ symbol: string; timeframe: Timeframe; provider: string }> = [];
  for (const market of universe) {
    const support = providerSupport(market);
    if (!support.supported || !support.provider) {
      summary.skipped += 1;
      console.log(JSON.stringify({ type: 'instrument', symbol: market.symbol, provider: market.provider, status: 'skipped', reason: support.reason }));
      continue;
    }
    for (const value of requestedTimeframes) {
      const timeframe = value as Timeframe;
      if (!PROVIDER_CAPABILITIES[support.provider].timeframes.includes(timeframe) || !supportsTimeframe(market, timeframe)) {
        summary.skipped += 1;
        console.log(JSON.stringify({ type: 'model', symbol: market.symbol, provider: support.provider, timeframe, status: 'skipped', reason: 'Timeframe is not supported by this provider adapter.' }));
        continue;
      }
      jobs.push({ symbol: market.symbol, timeframe, provider: support.provider });
    }
  }

  console.log(JSON.stringify({ type: 'training-queue', models: jobs.length }));
  for (let index = 0; index < jobs.length; index += 1) {
    const job = jobs[index]!;
    summary.attempted += 1;
    const checkedAt = new Date().toISOString();
    const result = await retrain(job.symbol, job.timeframe);
    if (result.ok) {
      summary.trained += 1;
      if (result.noEdge) summary.noEdge += 1;
    } else summary.failed += 1;
    console.log(JSON.stringify({
      type: 'model', symbol: job.symbol, provider: job.provider, timeframe: job.timeframe,
      status: result.ok ? result.noEdge ? 'trained-no-edge' : 'trained' : 'failed',
      version: result.version, metrics: result.metrics, error: result.error, checkedAt,
      completed: index + 1, total: jobs.length,
    }));
    if (index < jobs.length - 1) await sleep(intervalMs);
  }

  console.log(JSON.stringify({ type: 'training-summary', ...summary, queuedModels: jobs.length, completedAt: new Date().toISOString() }));
  if (summary.failed > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(JSON.stringify({ type: 'training-fatal', reason: error instanceof Error ? error.message : 'Unknown training failure.' }));
  process.exitCode = 1;
});
