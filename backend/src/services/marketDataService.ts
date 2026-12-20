import { createHash } from 'node:crypto';
import { TIMEFRAMES, type Candle, type Market, type MarketDataIdentity, type Timeframe } from '../../../src/lib/types';
import { getMarket } from '../../../src/lib/markets';
import { providerSupport } from '../../../src/lib/marketCapabilities';
import { config } from '../config';
import { fetchWithTimeout } from '../../../src/lib/providers/request';
import { readJsonSafe } from '../../../shared/http';
import { ProviderBackoff, type ProviderBackoffSnapshot } from './providerBackoff';
import { candleSeconds, selectClosedCandles } from '../trader/candle-math';
import { traderConfig } from '../trader/config';
import { fetchBinanceUsCandles, fetchBinanceUsTicker, getBinanceUsDiagnostics, getBinanceUsMarket, getBinanceUsMarkets } from './binanceUsMarketData';
import { evaluateMarketSession, filterClosedSessionCandles } from '../trader/sessions';

// Provider base URLs — configurable via env for testing overrides
const MASSIVE_REST = process.env.MASSIVE_REST_URL ?? 'https://api.massive.com';
const TWELVEDATA_REST = process.env.TWELVEDATA_REST_URL ?? 'https://api.twelvedata.com';
const TWELVEDATA_TIMEFRAMES: Record<Exclude<Timeframe, '3m'>, string> = {
  '1m': '1min', '5m': '5min', '15m': '15min', '30m': '30min',
  '1h': '1h', '4h': '4h', '1d': '1day', '1w': '1week', '1M': '1month',
};
const MASSIVE_TIMEFRAMES: Record<Timeframe, { multiplier: number; timespan: 'minute' | 'hour' | 'day' | 'week' | 'month'; minutes: number }> = {
  '1m': { multiplier: 1, timespan: 'minute', minutes: 1 },
  '3m': { multiplier: 3, timespan: 'minute', minutes: 3 },
  '5m': { multiplier: 5, timespan: 'minute', minutes: 5 },
  '15m': { multiplier: 15, timespan: 'minute', minutes: 15 },
  '30m': { multiplier: 30, timespan: 'minute', minutes: 30 },
  '1h': { multiplier: 1, timespan: 'hour', minutes: 60 },
  '4h': { multiplier: 4, timespan: 'hour', minutes: 240 },
  '1d': { multiplier: 1, timespan: 'day', minutes: 1440 },
  '1w': { multiplier: 1, timespan: 'week', minutes: 10080 },
  '1M': { multiplier: 1, timespan: 'month', minutes: 43200 },
};

// TTL cache for market data — avoids hammering provider APIs under polling load
const CACHE_TTL_MS: Record<Timeframe, number> = {
  '1m': 5_000, '3m': 5_000, '5m': 10_000, '15m': 15_000, '30m': 30_000,
  '1h': 60_000, '4h': 120_000, '1d': 300_000, '1w': 600_000, '1M': 3_600_000,
};

interface CacheEntry {
  series: MarketDataSeries;
  fetchedAt: number;
  expiresAt: number;
}
const marketDataCache = new Map<string, CacheEntry>();

export class MarketDataProviderError extends Error {
  constructor(readonly provider: string, readonly status: number, readonly retryAfter: string | null) {
    super(`${provider} market data failed (${status}).`);
  }
}

const inFlightMarketRequests = new Map<string, Map<number, Promise<MarketDataSeries>>>();

// These states follow provider 429 responses only; plan quotas are enforced by the provider.
let massiveBackoff = new ProviderBackoff();
// Pace Twelve Data calls globally so concurrent chart and worker traffic do not burst.
const TWELVEDATA_MIN_REQUEST_INTERVAL_MS = 8_000;
let twelveDataBackoff = new ProviderBackoff(Date.now, undefined, TWELVEDATA_MIN_REQUEST_INTERVAL_MS);
let binanceUsBackoff = new ProviderBackoff();

export function getProviderBackoffSnapshots(): { massive: ProviderBackoffSnapshot; twelveData: ProviderBackoffSnapshot; binanceUs: ProviderBackoffSnapshot } {
  return { massive: massiveBackoff.snapshot(), twelveData: twelveDataBackoff.snapshot(), binanceUs: binanceUsBackoff.snapshot() };
}

export { getBinanceUsDiagnostics, fetchBinanceUsTicker, getBinanceUsMarket, getBinanceUsMarkets };

export function resetProviderBackoffsForTests(): void {
  massiveBackoff = new ProviderBackoff();
  twelveDataBackoff = new ProviderBackoff(Date.now, undefined, TWELVEDATA_MIN_REQUEST_INTERVAL_MS);
  binanceUsBackoff = new ProviderBackoff();
}

export function clearMarketDataCache(): void {
  marketDataCache.clear();
  inFlightMarketRequests.clear();
}

async function resolveMarketDataInstrument(symbol: string): Promise<Market | undefined> {
  const configured = getMarket(symbol);
  if (configured?.provider === 'binanceus') {
    try {
      return await getBinanceUsMarket(symbol);
    } catch (error) {
      const status = (error as { status?: unknown }).status;
      if (typeof status === 'number') {
        const retryAfter = (error as { retryAfter?: unknown }).retryAfter;
        const retryAfterHeader = typeof retryAfter === 'string' ? retryAfter : null;
        if (status === 429) binanceUsBackoff.record429(retryAfterDelayMs(retryAfterHeader));
        throw new MarketDataProviderError('Binance.US', status, retryAfterHeader);
      }
      throw error;
    }
  }
  return configured ?? getBinanceUsMarket(symbol);
}

export function getCachedCandleFreshness(symbols: string[], timeframes: Timeframe[], staleMultiplier: number) {
  const now = Date.now();
  return [...new Set(symbols)].flatMap((symbol) => [...new Set(timeframes)].map((timeframe) => {
    const cached = [...marketDataCache.entries()]
      .filter(([key]) => {
        const parsed = JSON.parse(key) as [string, Timeframe, number];
        return parsed[0] === symbol && parsed[1] === timeframe;
      })
      .map(([, entry]) => entry)
      .sort((left, right) => right.fetchedAt - left.fetchedAt)[0];
    const checkedAt = new Date(now).toISOString();
    const market = getMarket(symbol);
    const newestClosed = cached && selectClosedCandles(cached.series.candles, timeframe, now).at(-1);
    if (!newestClosed) return { symbol, timeframe, status: 'unverified' as const, reason: 'No cached closed candle is available.', checkedAt, newestClosedCandleAt: null, latestClosedPrice: null, ageMs: null };
    const candleTime = newestClosed.time * 1000;
    const ageMs = Math.max(0, now - candleTime - candleSeconds(timeframe, newestClosed.time) * 1000);
    const marketClosed = Boolean(market && !evaluateMarketSession(market, now).allowed);
    const stale = !marketClosed && ageMs > candleSeconds(timeframe, newestClosed.time) * 1000 * staleMultiplier;
    return { symbol, timeframe, status: stale ? 'degraded' as const : 'ok' as const, reason: marketClosed ? 'Market session is closed; expected closure is excluded from freshness.' : stale ? 'Cached candle exceeds the configured age threshold.' : 'Cached closed candle is within the configured age threshold.', checkedAt, newestClosedCandleAt: new Date(candleTime).toISOString(), latestClosedPrice: newestClosed.close, ageMs };
  }));
}

export async function probeMarketData(canonicalSymbol: string, timeframe: Timeframe = '1m', requestedLimit = 60): Promise<{
  candleCount: number;
  closedCandleCount: number;
  latestClosedCandleAt: string | null;
  ageMs: number | null;
  stale: boolean;
  provider: string;
  sourceInstrument: string;
}> {
  const instrument = await resolveMarketDataInstrument(canonicalSymbol);
  if (!instrument) throw new Error('Market probe is not configured for this instrument.');
  const support = providerSupport(instrument);
  if (!support.supported || !support.provider || !support.sourceSymbol) throw new Error(`Market probe is not configured for this instrument. ${support.reason}`);
  const probeInstrument = { ...instrument, provider: support.provider, canonicalSymbol: instrument.canonicalSymbol ?? canonicalSymbol, sourceSymbol: support.sourceSymbol };
  const providerCandles = await fetchFromProvider(probeInstrument, timeframe, requestedLimit);
  const candles = filterClosedSessionCandles(probeInstrument, timeframe, providerCandles);
  validateCandles(candles, probeInstrument, timeframe);
  const now = Date.now();
  const marketOpen = evaluateMarketSession(probeInstrument, now).allowed;
  const closed = selectClosedCandles(candles, timeframe, now, traderConfig.CLOSE_GRACE_MS);
  const latest = closed.at(-1);
  const sourceInstrument = support.sourceSymbol;
  if (!latest) return { candleCount: candles.length, closedCandleCount: 0, latestClosedCandleAt: null, ageMs: null, stale: marketOpen, provider: support.provider, sourceInstrument };
  const durationMs = candleSeconds(timeframe, latest.time) * 1000;
  const ageMs = Math.max(0, now - latest.time * 1000 - durationMs);
  return {
    candleCount: candles.length,
    closedCandleCount: closed.length,
    latestClosedCandleAt: new Date(latest.time * 1000).toISOString(),
    ageMs,
    stale: marketOpen && ageMs > durationMs * config.marketDataMaxStaleTtlMultiplier,
    provider: support.provider,
    sourceInstrument,
  };
}

export function isTimeframe(value: unknown): value is Timeframe {
  return typeof value === 'string' && TIMEFRAMES.some((timeframe) => timeframe.value === value);
}

export interface MarketDataSeries {
  instrument: Pick<Market, 'id' | 'canonicalSymbol' | 'sourceSymbol' | 'baseAsset' | 'quoteAsset' | 'priceCurrency' | 'provider' | 'marketType'>;
  timeframe: Timeframe;
  identity: MarketDataIdentity;
  dataset: {
    id: string;
    provider: NonNullable<Market['provider']>;
    sourceInstrument: string;
    quoteCurrency: string;
    timeframe: Timeframe;
    startTimestamp: number | null;
    endTimestamp: number | null;
    dataVersion: string;
  };
  candles: Candle[];
  fetchedAt: number;
  stale: boolean;
}

function candleContentVersion(provider: string, candles: Candle[]): string {
  const contentHash = createHash('sha256').update(JSON.stringify(candles.map(({ time, open, high, low, close, volume }) =>
    [time, open, high, low, close, volume]))).digest('hex');
  return `${provider}-ohlcv-v1:sha256:${contentHash}`;
}

export function fetchMarketData(canonicalSymbol: string, timeframe: Timeframe, limit = 1000): Promise<MarketDataSeries> {
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) return Promise.reject(new Error('Candle limit must be an integer between 1 and 1000.'));

  // Check TTL cache first — return fresh or stale entry
  const cacheKey = JSON.stringify([canonicalSymbol, timeframe, limit]);
  const cached = marketDataCache.get(cacheKey);
  if (cached && Date.now() <= cached.expiresAt) {
    marketDataCache.delete(cacheKey);
    marketDataCache.set(cacheKey, cached);
    return Promise.resolve({ ...cached.series, fetchedAt: cached.fetchedAt, stale: false });
  }

  // De-duplicate in-flight requests
  const inflightKey = JSON.stringify([canonicalSymbol, timeframe]);
  const requests = inFlightMarketRequests.get(inflightKey);
  const matchingRequest = [...(requests ?? [])]
    .filter(([requestedLimit]) => requestedLimit >= limit)
    .sort(([left], [right]) => left - right)[0]?.[1];
  if (matchingRequest) {
    return matchingRequest
      .then((series) => limitMarketDataSeries(series, limit))
      .catch((error: unknown) => returnStaleOrThrow(cacheKey, cached, timeframe, canonicalSymbol, error));
  }

  const pending = requests ?? new Map<number, Promise<MarketDataSeries>>();
  const request = fetchMarketDataUncoalesced(canonicalSymbol, timeframe, limit);
  pending.set(limit, request);
  inFlightMarketRequests.set(inflightKey, pending);
  return request.finally(() => {
    pending.delete(limit);
    if (pending.size === 0) inFlightMarketRequests.delete(inflightKey);
  }).catch((error: unknown) => returnStaleOrThrow(cacheKey, cached, timeframe, canonicalSymbol, error));
}

// Historical requests use explicit provider date bounds and reject incomplete pagination rather than returning a truncated series.
export async function fetchHistoricalMarketData(canonicalSymbol: string, timeframe: Timeframe, startMs: number, endMs: number): Promise<MarketDataSeries> {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs >= endMs) throw new Error('Historical market data range is invalid.');
  const configuredInstrument = await resolveMarketDataInstrument(canonicalSymbol);
  if (!configuredInstrument) throw new Error(`Unknown canonical instrument: ${canonicalSymbol}`);
  const support = providerSupport(configuredInstrument);
  if (!support.supported || !support.provider || !support.sourceSymbol) throw new Error(`No supported market-data adapter is available for ${canonicalSymbol}.`);
  const instrument: Market = { ...configuredInstrument, provider: support.provider,
    id: configuredInstrument.id ?? canonicalSymbol, canonicalSymbol: configuredInstrument.canonicalSymbol ?? canonicalSymbol,
    sourceSymbol: support.sourceSymbol };
  const raw = instrument.provider === 'massive'
    ? await fetchMassiveHistoricalCandles(instrument, timeframe, startMs, endMs)
    : instrument.provider === 'binanceus'
      ? await fetchBinanceUsHistoricalCandles(instrument.sourceSymbol!, timeframe, startMs, endMs)
      : await fetchTwelveDataHistoricalCandles(instrument, timeframe, startMs, endMs);
  const candles = filterClosedSessionCandles(instrument, timeframe, selectClosedCandles(raw, timeframe, Date.now(), traderConfig.CLOSE_GRACE_MS));
  validateCandles(candles, instrument, timeframe);
  if (!candles.length) throw new Error(`No historical candles are available for ${canonicalSymbol}.`);
  const provider = instrument.provider!; const sourceInstrument = instrument.sourceSymbol!;
  const startTimestamp = candles[0]!.time; const endTimestamp = candles.at(-1)!.time;
  const dataVersion = candleContentVersion(provider, candles);
  const datasetId = [provider, sourceInstrument, instrument.quoteAsset, timeframe, startTimestamp, endTimestamp, dataVersion].join(':');
  const identity: MarketDataIdentity = { instrumentId: instrument.id!, canonicalSymbol: instrument.canonicalSymbol!,
    sourceSymbol: sourceInstrument, provider, baseAsset: instrument.baseAsset, quoteAsset: instrument.quoteAsset,
    marketType: instrument.marketType, timeframe, startTimestamp, endTimestamp, datasetId, dataVersion };
  return { instrument: { id: instrument.id, canonicalSymbol: instrument.canonicalSymbol, sourceSymbol: sourceInstrument,
    baseAsset: instrument.baseAsset, quoteAsset: instrument.quoteAsset, priceCurrency: instrument.priceCurrency,
    provider, marketType: instrument.marketType }, timeframe, identity,
    dataset: { id: datasetId, provider, sourceInstrument, quoteCurrency: instrument.quoteAsset, timeframe,
      startTimestamp, endTimestamp, dataVersion }, candles, fetchedAt: Date.now(), stale: false };
}

// Massive pages chronological aggregates through next_url; continuation URLs are restricted to the configured host.
async function fetchMassiveHistoricalCandles(instrument: Market, timeframe: Timeframe, startMs: number, endMs: number): Promise<Candle[]> {
  const apiKey = config.massiveApiKey;
  if (!apiKey || !instrument.sourceSymbol) throw new Error('Historical market data is not configured.');
  const interval = MASSIVE_TIMEFRAMES[timeframe];
  const query = new URLSearchParams({ adjusted: 'true', sort: 'asc', limit: '50000' });
  let nextUrl: string | undefined = `${MASSIVE_REST}/v2/aggs/ticker/${encodeURIComponent(instrument.sourceSymbol)}/range/${interval.multiplier}/${interval.timespan}/${Math.floor(startMs)}/${Math.floor(endMs)}?${query}`;
  const origin = new URL(MASSIVE_REST).origin;
  const candles: Candle[] = [];
  let pages = 0;
  while (nextUrl) {
    if (++pages > 100) throw new Error('Historical pagination exceeded the supported request size.');
    const pageUrl = new URL(nextUrl);
    if (pageUrl.origin !== origin || !pageUrl.pathname.startsWith('/v2/aggs/ticker/')) throw new Error('Historical provider returned an invalid continuation URL.');
    await massiveBackoff.wait();
    const response = await fetchWithTimeout(pageUrl.toString(), { headers: { Authorization: `Bearer ${apiKey}` } });
    const { payload: body } = await readJsonSafe<{ status?: string; error?: string; message?: string; ticker?: string;
      next_url?: string; results?: Array<{ o: number; h: number; l: number; c: number; v?: number; t: number }> }>(response);
    if (!response.ok) {
      const retryAfter = response.headers.get('retry-after');
      if (response.status === 429) massiveBackoff.record429(retryAfterDelayMs(retryAfter));
      throw new MarketDataProviderError('Massive', response.status, retryAfter);
    }
    if (!body || body.status === 'ERROR' || body.ticker !== instrument.sourceSymbol) throw new Error('Historical provider response could not be validated.');
    for (const bar of body.results ?? []) candles.push({ time: Math.floor(bar.t / 1000), open: Number(bar.o), high: Number(bar.h),
      low: Number(bar.l), close: Number(bar.c), volume: Number(bar.v ?? 0) });
    nextUrl = body.next_url;
  }
  return candles.sort((left, right) => left.time - right.time);
}

// Twelve Data's explicit date ranges are split into time-bounded requests below the documented output-size ceiling.
async function fetchTwelveDataHistoricalCandles(instrument: Market, timeframe: Timeframe, startMs: number, endMs: number): Promise<Candle[]> {
  const apiKey = config.twelveDataApiKey;
  if (!apiKey || !instrument.sourceSymbol || timeframe === '3m') throw new Error('Historical market data is not configured for this timeframe.');
  const intervalSeconds = MASSIVE_TIMEFRAMES[timeframe].minutes * 60;
  const chunkMs = intervalSeconds * 4_000 * 1000;
  const candles: Candle[] = [];
  for (let chunkStart = startMs; chunkStart < endMs; chunkStart += chunkMs) {
    const chunkEnd = Math.min(endMs, chunkStart + chunkMs);
    const query = new URLSearchParams({ symbol: instrument.sourceSymbol, interval: TWELVEDATA_TIMEFRAMES[timeframe],
      timezone: 'UTC', order: 'ASC', start_date: new Date(chunkStart).toISOString(), end_date: new Date(chunkEnd).toISOString(), apikey: apiKey });
    await twelveDataBackoff.wait();
    const response = await fetchWithTimeout(`${TWELVEDATA_REST}/time_series?${query}`);
    const { payload: body } = await readJsonSafe<{ status?: string; message?: string; meta?: { symbol?: string };
      values?: Array<{ datetime: string; open: string; high: string; low: string; close: string; volume?: string }> }>(response);
    if (!response.ok) {
      const retryAfter = response.headers.get('retry-after');
      if (response.status === 429) twelveDataBackoff.record429(retryAfterDelayMs(retryAfter, 60_000));
      throw new MarketDataProviderError('Twelve Data', response.status, retryAfter);
    }
    if (!body || body.status === 'error' || !body.values || body.meta?.symbol?.trim().toUpperCase() !== instrument.sourceSymbol.trim().toUpperCase()) {
      throw new Error('Historical provider response could not be validated.');
    }
    if (body.values.length >= 5000) throw new Error('Twelve Data returned a full page for a bounded date range; coverage is not assumed complete.');
    for (const bar of body.values) candles.push({ time: Math.floor(parseUtcTimestamp(bar.datetime) / 1000), open: Number(bar.open),
      high: Number(bar.high), low: Number(bar.low), close: Number(bar.close), volume: Number(bar.volume ?? 0) });
  }
  return [...new Map(candles.filter((bar) => bar.time * 1000 >= startMs && bar.time * 1000 <= endMs)
    .map((bar) => [bar.time, bar])).values()].sort((left, right) => left.time - right.time);
}

async function fetchBinanceUsHistoricalCandles(symbol: string, timeframe: Timeframe, startMs: number, endMs: number): Promise<Candle[]> {
  const candles: Candle[] = [];
  let cursor = startMs;
  let pages = 0;
  while (cursor < endMs) {
    if (++pages > 1000) throw new Error('Binance.US historical pagination exceeded the supported request size.');
    const page = await fetchBinanceUsCandles(symbol, timeframe, 1000, cursor, endMs);
    if (!page.length) break;
    candles.push(...page);
    if (page.length < 1000) break;
    const nextCursor = (page.at(-1)!.closeTime ?? page.at(-1)!.time) * 1000 + 1000;
    if (nextCursor <= cursor) throw new Error('Binance.US historical pagination did not advance.');
    cursor = nextCursor;
  }
  return [...new Map(candles.filter((candle) => candle.time * 1000 >= startMs && candle.time * 1000 <= endMs)
    .map((candle) => [candle.time, candle])).values()].sort((left, right) => left.time - right.time);
}

// A slower, older in-flight request must not displace a newer cached series. Prefer the
// latest candle time (fetchedAt is stamped on completion, so it favours late arrivals)
// and use fetchedAt only to break ties.
function isNewerSeries(candidate: MarketDataSeries, incumbent: CacheEntry): boolean {
  const candidateLatest = candidate.candles.at(-1)?.time ?? -1;
  const incumbentLatest = incumbent.series.candles.at(-1)?.time ?? -1;
  if (candidateLatest !== incumbentLatest) return candidateLatest > incumbentLatest;
  return candidate.fetchedAt >= incumbent.series.fetchedAt;
}

function returnStaleOrThrow(cacheKey: string, cached: CacheEntry | undefined, timeframe: Timeframe, symbol: string, error: unknown): Promise<MarketDataSeries> {
  if (!cached) return Promise.reject(error);
  const ttl = CACHE_TTL_MS[timeframe] ?? 15_000;
  const ageMs = Date.now() - cached.fetchedAt;
  const maxStaleMs = ttl * config.marketDataMaxStaleTtlMultiplier;
  if (ageMs > maxStaleMs) return Promise.reject(error);

  // Keep the fallback in the LRU queue without extending its original age, but never
  // replace a newer entry that another request cached while this one was in flight.
  const current = marketDataCache.get(cacheKey);
  const fallback = current && isNewerSeries(current.series, cached) ? current : cached;
  marketDataCache.delete(cacheKey);
  marketDataCache.set(cacheKey, fallback);
  evictOldestCacheEntries();
  console.warn({ symbol, timeframe, ageMs }, 'serving stale market data after provider failure');
  return Promise.resolve({ ...cached.series, fetchedAt: cached.fetchedAt, stale: true });
}

function evictOldestCacheEntries(): void {
  while (marketDataCache.size > config.marketDataCacheMaxEntries) {
    const oldestKey = marketDataCache.keys().next().value as string | undefined;
    if (!oldestKey) return;
    marketDataCache.delete(oldestKey);
  }
}

async function fetchMarketDataUncoalesced(canonicalSymbol: string, timeframe: Timeframe, limit: number): Promise<MarketDataSeries> {
  const configuredInstrument = await resolveMarketDataInstrument(canonicalSymbol);
  if (!configuredInstrument) throw new Error(`Unknown canonical instrument: ${canonicalSymbol}`);
  const support = providerSupport(configuredInstrument);
  if (!support.supported || !support.provider || !support.sourceSymbol) {
    throw new Error(`No supported market-data adapter is available for ${canonicalSymbol}. ${support.reason}`);
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new Error('Candle limit must be an integer between 1 and 1000.');
  const instrument: Market = {
    ...configuredInstrument,
    provider: support.provider,
    id: configuredInstrument.id ?? canonicalSymbol,
    canonicalSymbol: configuredInstrument.canonicalSymbol ?? canonicalSymbol,
    sourceSymbol: support.sourceSymbol,
  };

  const providerCandles = await fetchFromProvider(instrument, timeframe, limit);
  const candles = filterClosedSessionCandles(instrument, timeframe, providerCandles);
  validateCandles(candles, instrument, timeframe);
  const provider = instrument.provider;
  const sourceInstrument = instrument.sourceSymbol!;
  const startTimestamp = candles[0]?.time ?? null;
  const endTimestamp = candles.at(-1)?.time ?? null;
  const dataVersion = candleContentVersion(provider, candles);
  const datasetId = [provider, sourceInstrument, instrument.quoteAsset, timeframe, startTimestamp ?? 'empty', endTimestamp ?? 'empty', dataVersion].join(':');

  const identity: MarketDataIdentity = {
    instrumentId: instrument.id ?? canonicalSymbol,
    canonicalSymbol: instrument.canonicalSymbol ?? canonicalSymbol,
    sourceSymbol: sourceInstrument,
    provider,
    baseAsset: instrument.baseAsset,
    quoteAsset: instrument.quoteAsset,
    marketType: instrument.marketType,
    timeframe,
    startTimestamp,
    endTimestamp,
    datasetId,
    dataVersion,
  };

  const fetchedAt = Date.now();
  const series: MarketDataSeries = {
    instrument: {
      id: instrument.id,
      canonicalSymbol: instrument.canonicalSymbol,
      sourceSymbol: instrument.sourceSymbol,
      baseAsset: instrument.baseAsset,
      quoteAsset: instrument.quoteAsset,
      priceCurrency: instrument.priceCurrency,
      provider: instrument.provider,
      marketType: instrument.marketType,
    },
    timeframe,
    identity,
    dataset: {
      id: datasetId,
      provider,
      sourceInstrument,
      quoteCurrency: instrument.quoteAsset,
      timeframe,
      startTimestamp,
      endTimestamp,
      dataVersion,
    },
    candles,
    fetchedAt,
    stale: false,
  };

  // Store in TTL cache, guarding against out-of-order completions writing stale data.
  const ttl = CACHE_TTL_MS[timeframe] ?? 15_000;
  const cacheKey = JSON.stringify([canonicalSymbol, timeframe, limit]);
  const existing = marketDataCache.get(cacheKey);
  if (existing && !isNewerSeries(series, existing)) return series;
  marketDataCache.delete(cacheKey);
  marketDataCache.set(cacheKey, { series, fetchedAt, expiresAt: fetchedAt + ttl });
  evictOldestCacheEntries();

  return series;
}

async function fetchFromProvider(instrument: Market, timeframe: Timeframe, requestedLimit: number): Promise<Candle[]> {
  const sourceSymbol = instrument.sourceSymbol;
  if (!sourceSymbol) throw new Error(`No source symbol is configured for ${instrument.canonicalSymbol}.`);
  if (instrument.provider === 'binanceus') {
    await binanceUsBackoff.wait();
    try {
      return await fetchBinanceUsCandles(sourceSymbol, timeframe, requestedLimit);
    } catch (error) {
      const status = (error as { status?: unknown }).status;
      if (typeof status === 'number') {
        const retryAfter = (error as { retryAfter?: unknown }).retryAfter;
        const retryAfterHeader = typeof retryAfter === 'string' ? retryAfter : null;
        if (status === 429) binanceUsBackoff.record429(retryAfterDelayMs(retryAfterHeader));
        throw new MarketDataProviderError('Binance.US', status, retryAfterHeader);
      }
      throw error;
    }
  }

  if (instrument.provider === 'massive') {
    const apiKey = config.massiveApiKey;
    if (!apiKey) throw new Error('MASSIVE_API_KEY is not configured on the server.');
    const limit = Math.min(requestedLimit, 1000);
    const interval = MASSIVE_TIMEFRAMES[timeframe];
    const minutes = interval.minutes * limit * 1.5;
    const from = new Date(Date.now() - minutes * 60_000).toISOString().slice(0, 10);
    const to = new Date().toISOString().slice(0, 10);
    const query = new URLSearchParams({ adjusted: 'true', sort: 'desc', limit: String(limit) });
    const url = `${MASSIVE_REST}/v2/aggs/ticker/${encodeURIComponent(sourceSymbol)}/range/${interval.multiplier}/${interval.timespan}/${from}/${to}?${query}`;
    // API key in Authorization header, never in URL query string
    await massiveBackoff.wait();
    const response = await fetchWithTimeout(url, { headers: { Authorization: `Bearer ${apiKey}` } });
    const { payload: body } = await readJsonSafe<{
      status?: string;
      error?: string;
      message?: string;
      ticker?: string;
      results?: Array<{ o: number; h: number; l: number; c: number; v?: number; t: number }>;
    }>(response);
    if (!response.ok) {
      const retryAfter = response.headers.get('retry-after');
      if (response.status === 429) massiveBackoff.record429(retryAfterDelayMs(retryAfter));
      throw new MarketDataProviderError('Massive', response.status, retryAfter);
    }
    if (!body) throw new Error('Massive returned an empty or invalid response.');
    if (body.status === 'ERROR') throw new Error(`Massive market data failed: ${body.error ?? body.message ?? 'provider error'}.`);
    if (body.ticker !== sourceSymbol) throw new Error(`Massive returned mismatched instrument metadata for ${instrument.canonicalSymbol}.`);
    const candles = (body.results ?? []).map((bar) => ({
      time: Math.floor(bar.t / 1000), open: Number(bar.o), high: Number(bar.h), low: Number(bar.l), close: Number(bar.c), volume: Number(bar.v ?? 0),
    })).reverse();
    if (candles.length === 0) throw new Error(`Massive returned no candles for ${instrument.canonicalSymbol}.`);
    return candles;
  }

  if (instrument.provider === 'twelvedata') {
    const apiKey = config.twelveDataApiKey;
    if (!apiKey) throw new Error('TWELVEDATA_API_KEY is not configured on the server.');
    const limit = Math.min(requestedLimit, 1000);
    const sourceTimeframe = timeframe === '3m' ? '1m' : timeframe;
    const sourceLimit = timeframe === '3m' ? Math.min(limit * 3, 3000) : limit;
    const query = new URLSearchParams({ symbol: sourceSymbol, interval: TWELVEDATA_TIMEFRAMES[sourceTimeframe], outputsize: String(sourceLimit), timezone: 'UTC', apikey: apiKey });
    await twelveDataBackoff.wait();
    const response = await fetchWithTimeout(`${TWELVEDATA_REST}/time_series?${query}`);
    const { payload: body } = await readJsonSafe<{
      status?: string;
      message?: string;
      meta?: { symbol?: string };
      values?: Array<{ datetime: string; open: string; high: string; low: string; close: string; volume?: string }>;
    }>(response);
    if (!response.ok) {
      const retryAfter = response.headers.get('retry-after');
      if (response.status === 429) twelveDataBackoff.record429(retryAfterDelayMs(retryAfter, 60_000));
      throw new MarketDataProviderError('Twelve Data', response.status, retryAfter);
    }
    if (!body) throw new Error('Twelve Data returned an empty or invalid response.');
    if (body.status === 'error') throw new Error(`Twelve Data market data failed: ${body.message ?? 'provider error'}.`);
    if (!body.values) throw new Error('Twelve Data returned no candle series.');
    if (body.meta?.symbol?.trim().toUpperCase() !== sourceSymbol.trim().toUpperCase()) {
      throw new Error(`Twelve Data returned mismatched instrument metadata for ${instrument.canonicalSymbol}.`);
    }
    const candles = body.values.map((bar) => ({
      time: Math.floor(parseUtcTimestamp(bar.datetime) / 1000),
      open: Number(bar.open), high: Number(bar.high), low: Number(bar.low), close: Number(bar.close), volume: Number(bar.volume ?? 0),
    })).reverse();
    if (candles.length === 0) throw new Error(`Twelve Data returned no candles for ${instrument.canonicalSymbol}.`);
    return timeframe === '3m' ? aggregateThreeMinuteCandles(candles, limit) : candles;
  }

  throw new Error(`Unsupported provider for ${instrument.canonicalSymbol}.`);
}

function aggregateThreeMinuteCandles(candles: Candle[], limit: number, nowMs = Date.now()): Candle[] {
  const intervalSeconds = 3 * 60;
  const aggregated: Candle[] = [];
  let current: Candle | undefined;
  let count = 0;
  let lastSourceTime: number | undefined;

  const finish = () => {
    if (!current) return;
    // A bucket is only complete when all three source minutes arrived AND its boundary
    // has passed. Returning a forming bucket as a closed Candle lets analysis consume it.
    const intervalIsClosed = (current.time + intervalSeconds) * 1000 <= nowMs;
    if (count === 3 && intervalIsClosed) aggregated.push(current);
  };

  for (const candle of candles) {
    const bucketStart = Math.floor(candle.time / intervalSeconds) * intervalSeconds;
    if (bucketStart !== current?.time) {
      finish();
      current = candle.time === bucketStart ? { ...candle } : undefined;
      count = current ? 1 : 0;
      lastSourceTime = current ? candle.time : undefined;
      continue;
    }
    if (candle.time !== lastSourceTime! + 60 || count >= 3) {
      current = undefined;
      count = 0;
      lastSourceTime = undefined;
      continue;
    }
    current = {
      ...current,
      high: Math.max(current.high, candle.high),
      low: Math.min(current.low, candle.low),
      close: candle.close,
      volume: current.volume + candle.volume,
    };
    count += 1;
    lastSourceTime = candle.time;
  }
  finish();
  return aggregated.slice(-limit);
}

function parseUtcTimestamp(value: string): number {
  const hasTimezone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value);
  return Date.parse(hasTimezone ? value : `${value.replace(' ', 'T')}Z`);
}

function retryAfterDelayMs(header: string | null, fallbackMs = 1_000): number {
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds > 0) return seconds * 1000;
  const date = header ? Date.parse(header) : Number.NaN;
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : fallbackMs;
}

function limitMarketDataSeries(series: MarketDataSeries, limit: number): MarketDataSeries {
  const candles = series.candles.slice(-limit);
  if (candles.length === series.candles.length) return series;

  const startTimestamp = candles[0]?.time ?? null;
  const endTimestamp = candles.at(-1)?.time ?? null;
  const dataVersion = candleContentVersion(series.dataset.provider, candles);
  const datasetId = [series.dataset.provider, series.dataset.sourceInstrument, series.instrument.quoteAsset, series.timeframe, startTimestamp ?? 'empty', endTimestamp ?? 'empty', dataVersion].join(':');

  return {
    ...series,
    identity: { ...series.identity, startTimestamp, endTimestamp, datasetId, dataVersion },
    dataset: { ...series.dataset, startTimestamp, endTimestamp, id: datasetId, dataVersion },
    candles,
  };
}

function validateCandles(candles: Candle[], instrument: Market, timeframe: Timeframe, nowMs = Date.now()): void {
  let previousTime: number | undefined;
  for (const candle of candles) {
    const values = [candle.time, candle.open, candle.high, candle.low, candle.close, candle.volume];
    const futureDated = candle.time * 1000 > nowMs;
    const misalignedCryptoBar = instrument.marketType === 'crypto' && timeframe !== '1w' && timeframe !== '1M'
      && candle.time % candleSeconds(timeframe, candle.time) !== 0;
    if (values.some((value) => !Number.isFinite(value))
      || candle.time < 0
      || futureDated
      || misalignedCryptoBar
      || candle.open <= 0
      || candle.high <= 0
      || candle.low <= 0
      || candle.close <= 0
      || candle.volume < 0
      || candle.high < Math.max(candle.open, candle.close, candle.low)
      || candle.low > Math.min(candle.open, candle.close, candle.high)
      || (previousTime !== undefined && candle.time <= previousTime)) {
      throw new Error(`Provider returned invalid, future-dated, misaligned, or unordered candles for ${instrument.canonicalSymbol}.`);
    }
    previousTime = candle.time;
  }
}
