// Holds server-side provider-verification state for registry instruments with existing adapters.
import { getCanonicalMarket, getCanonicalMarketUniverse, MARKET_UNIVERSE } from '../../../src/lib/markets';
import { isProviderSupportedMarket, providerSupport, supportsTimeframe } from '../../../src/lib/marketCapabilities';
import type { MarketDataProvider, Timeframe } from '../../../src/lib/types';
import { config } from '../config';
import { traderConfig } from '../trader/config';
import { MarketDataProviderError, fetchMarketData, probeMarketData } from './marketDataService';
import { hasFreshClosedCandleData } from '../trader/market-data-quality';
import { candleSeconds, selectClosedCandles } from '../trader/candle-math';

export type AvailabilityStatus = 'verified' | 'partially_verified' | 'unverified' | 'unavailable' | 'stale' | 'error';
export type AvailabilityProvider = MarketDataProvider | 'unsupported';
export interface TimeframeProbeResult {
  timeframe: Timeframe;
  status: AvailabilityStatus;
  testType?: 'provider_probe' | 'chart_request';
  environment?: 'test' | 'production';
  checkedAt?: number;
  candleCount?: number;
  closedCandleCount?: number;
  latestClosedCandleAt?: string | null;
  ageMs?: number | null;
  errorCategory?: string;
  reason?: string;
}
export interface MarketAvailability { symbol: string; provider: AvailabilityProvider; sourceInstrument: string; status: AvailabilityStatus; checkedAt: number | null; reason?: string; timeframes?: TimeframeProbeResult[] }

// Probe diagnostics use only the global abuse-protection interval, never provider-plan quotas.
export function marketProbeSpacingMs(): number { return config.marketProbeIntervalMs; }

export function getProbeableMarketSymbols(): string[] {
  return getCanonicalMarketUniverse()
    .filter((market) => market.isActive && isProviderSupportedMarket(market))
    .map((market) => market.symbol);
}

export function isProbeableMarket(symbol: string): boolean {
  return getProbeableMarketSymbols().includes(symbol);
}
const requiredTimeframes = [...new Set<Timeframe>([
  ...traderConfig.HTF_TIMEFRAMES as Timeframe[],
  traderConfig.SETUP_TIMEFRAME as Timeframe,
  ...traderConfig.TRIGGER_TIMEFRAMES as Timeframe[],
  traderConfig.MGMT_TIMEFRAME as Timeframe,
])];
const statuses = new Map<string, MarketAvailability>(MARKET_UNIVERSE.filter((market) => market.isActive).map((market) => {
  const support = providerSupport(market);
  return [market.symbol, {
    symbol: market.symbol,
    provider: support.supported && support.provider ? support.provider : 'unsupported',
    sourceInstrument: support.sourceSymbol ?? market.symbol,
    status: 'unverified',
    checkedAt: null,
    reason: support.supported ? 'No successful provider check has been recorded in this backend process.' : support.reason,
  }];
}));
let probeInProgress: Promise<MarketAvailability[]> | null = null;
let healthCheckQueue = Promise.resolve();
let nextHealthCheckAt = 0;
const healthCheckedAt = new Map<string, number>();
const inFlightHealthChecks = new Map<string, Promise<void>>();

function syncCanonicalAvailabilityRecords(): void {
  for (const market of getCanonicalMarketUniverse()) {
    if (statuses.has(market.symbol)) continue;
    const support = providerSupport(market);
    statuses.set(market.symbol, {
      symbol: market.symbol,
      provider: support.supported && support.provider ? support.provider : 'unsupported',
      sourceInstrument: support.sourceSymbol ?? market.symbol,
      status: 'unverified',
      checkedAt: null,
      reason: support.supported ? 'No successful provider check has been recorded in this backend process.' : support.reason,
    });
  }
}

export interface MarketReadiness { symbol: string; state: 'Ready' | 'Not ready'; reason: string | null; checkedAt: number | null }

// Present a plain user state while retaining detailed timeframe diagnostics for administrators.
export function getMarketReadiness(symbol: string): MarketReadiness {
  const market = statuses.get(symbol);
  const ready = market?.status === 'verified';
  const failedFrame = market?.timeframes?.find((frame) => frame.status !== 'verified');
  const reason = failedFrame ? `${failedFrame.timeframe}: ${failedFrame.reason ?? failedFrame.status}` : market?.reason ?? 'No provider check has been completed.';
  return { symbol, state: ready ? 'Ready' : 'Not ready', reason: ready ? null : reason, checkedAt: market?.checkedAt ?? null };
}

// Use the shared candle cache and a serialized server limiter to check every entry timeframe on demand.
export async function ensureMarketReadiness(symbols: readonly string[]): Promise<MarketReadiness[]> {
  const uniqueSymbols = [...new Set(symbols)];
  for (const symbol of uniqueSymbols) await ensureOneMarketReady(symbol);
  return uniqueSymbols.map(getMarketReadiness);
}

async function waitForHealthCheckSlot(): Promise<void> {
  const previous = healthCheckQueue;
  let release!: () => void;
  healthCheckQueue = new Promise<void>((resolve) => { release = resolve; });
  await previous;
  try {
    const delay = Math.max(0, nextHealthCheckAt - Date.now());
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    nextHealthCheckAt = Date.now() + marketProbeSpacingMs();
  } finally { release(); }
}

async function ensureOneMarketReady(symbol: string): Promise<void> {
  const inFlight = inFlightHealthChecks.get(symbol);
  if (inFlight) return inFlight;
  const check = refreshOneMarketReadiness(symbol);
  inFlightHealthChecks.set(symbol, check);
  try { await check; }
  finally { inFlightHealthChecks.delete(symbol); }
}

async function refreshOneMarketReadiness(symbol: string): Promise<void> {
  const lastCheck = healthCheckedAt.get(symbol) ?? 0;
  if (Date.now() - lastCheck < 30_000) return;
  const market = getCanonicalMarket(symbol);
  if (!market || !providerSupport(market).supported) return;
  healthCheckedAt.set(symbol, Date.now());
  for (const timeframe of requiredTimeframes) {
    await waitForHealthCheckSlot();
    try {
      const series = await fetchMarketData(symbol, timeframe, 60);
      const closed = selectClosedCandles(series.candles, timeframe, Date.now(), traderConfig.CLOSE_GRACE_MS);
      const latest = closed.at(-1);
      const ageMs = latest ? Math.max(0, Date.now() - (latest.time + candleSeconds(timeframe, latest.time)) * 1000) : null;
      const fresh = !series.stale && hasFreshClosedCandleData(series.candles, timeframe, Date.now(), config.marketDataMaxStaleTtlMultiplier, market);
      recordProviderTimeframeAvailability(symbol, timeframe, series.candles.length, closed.length,
        latest ? new Date(latest.time * 1000).toISOString() : null, ageMs, !fresh);
    } catch (error) {
      if (error instanceof MarketDataProviderError && error.status === 404) recordProviderUnavailable(symbol, timeframe);
      else recordProviderTimeframeError(symbol, timeframe, error instanceof MarketDataProviderError && error.status === 429
        ? 'rate-limited' : error instanceof Error && /timeout|timed out/i.test(error.message) ? 'timeout' : 'provider-or-validation-error');
    }
  }
}

export class MarketProbeInProgressError extends Error {
  constructor() {
    super('Another market availability probe is already running.');
    this.name = 'MarketProbeInProgressError';
  }
}

export function getMarketAvailability(): MarketAvailability[] {
  syncCanonicalAvailabilityRecords();
  const canonicalSymbols = new Set(getCanonicalMarketUniverse().map((market) => market.symbol));
  return [...statuses.values()]
    .filter((status) => canonicalSymbols.has(status.symbol))
    .map((status) => {
      const market = getCanonicalMarket(status.symbol);
      const monitored = [...new Set([...requiredTimeframes, ...config.marketIntelligenceTimeframes])];
      const checked = new Map((status.timeframes ?? []).map((result) => [result.timeframe, result]));
      const timeframes = monitored.map((timeframe): TimeframeProbeResult => checked.get(timeframe)
        ? { ...checked.get(timeframe)! }
        : !market || !supportsTimeframe(market, timeframe)
          ? { timeframe, status: 'unavailable', reason: 'This instrument does not support the timeframe.' }
          : { timeframe, status: 'unverified', reason: 'No provider check has been recorded for this timeframe.' });
      return { ...status, timeframes };
    });
}

function aggregateAvailability(timeframes: TimeframeProbeResult[]): AvailabilityStatus {
  if (!timeframes.length) return 'unverified';
  if (requiredTimeframes.every((required) => timeframes.some((result) => result.timeframe === required && result.status === 'verified'))) return 'verified';
  if (timeframes.some((result) => result.status === 'stale')) return 'stale';
  if (timeframes.some((result) => result.status === 'error')) return 'error';
  if (requiredTimeframes.every((required) => timeframes.some((result) => result.timeframe === required && result.status === 'unavailable'))) return 'unavailable';
  if (timeframes.some((result) => result.status === 'verified' || result.status === 'partially_verified')) return 'partially_verified';
  if (timeframes.some((result) => result.status === 'unavailable')) return 'partially_verified';
  return 'unverified';
}

// Record successful chart/backtest checks per timeframe without treating one request as full validation.
export function recordProviderTimeframeAvailability(
  symbol: string,
  timeframe: Timeframe,
  candleCount: number,
  closedCandleCount: number,
  latestClosedCandleAt: string | null,
  ageMs: number | null,
  stale: boolean,
): void {
  const current = statuses.get(symbol);
  if (!current || current.provider === 'unsupported') return;
  const status: AvailabilityStatus = stale ? 'stale' : closedCandleCount >= 50 ? 'verified' : candleCount > 0 ? 'partially_verified' : 'unverified';
  const timeframeResult: TimeframeProbeResult = {
    timeframe,
    status,
    testType: 'chart_request',
    environment: config.appEnvironment,
    checkedAt: Date.now(),
    candleCount,
    closedCandleCount,
    latestClosedCandleAt,
    ageMs,
    reason: status === 'stale' ? 'Latest closed candle exceeds the configured freshness threshold.'
      : status === 'partially_verified' ? `Only ${closedCandleCount} closed candles were returned; 50 are required.`
        : status === 'unverified' ? 'No valid candles were returned.' : undefined,
  };
  const timeframes = [...(current.timeframes ?? []).filter((result) => result.timeframe !== timeframe), timeframeResult];
  const aggregateStatus = aggregateAvailability(timeframes);
  statuses.set(symbol, {
    ...current,
    status: aggregateStatus,
    checkedAt: Date.now(),
    reason: aggregateStatus === 'verified' ? undefined
      : aggregateStatus === 'unavailable' ? 'Provider reports this instrument or a checked timeframe unavailable.'
        : aggregateStatus === 'partially_verified' ? 'Some required timeframes are verified; others still need checks.'
          : aggregateStatus === 'stale' ? 'Latest checked market data is stale.'
            : aggregateStatus === 'error' ? 'Provider checks failed; retry after resolving the reported errors.'
              : 'Provider data has not been verified on every required timeframe.',
    timeframes,
  });
}

// Convert a confirmed provider 404 into an explicit unavailable state.
export function recordProviderUnavailable(symbol: string, timeframe: Timeframe): void {
  const current = statuses.get(symbol);
  if (!current) return;
  const timeframes = [
    ...(current.timeframes ?? []).filter((result) => result.timeframe !== timeframe),
    { timeframe, testType: 'chart_request' as const, environment: config.appEnvironment, status: 'unavailable' as const, checkedAt: Date.now(), reason: 'Provider reports this instrument or timeframe is unavailable.' },
  ];
  const status = aggregateAvailability(timeframes);
  statuses.set(symbol, {
    ...current,
    status,
    checkedAt: Date.now(),
    reason: status === 'unavailable' ? 'Provider reports this instrument or timeframe unavailable.'
      : status === 'partially_verified' ? 'Some required timeframes are verified; others still need checks.'
        : current.reason,
    timeframes,
  });
}

export function recordProviderTimeframeError(symbol: string, timeframe: Timeframe, errorCategory: string): void {
  const current = statuses.get(symbol);
  if (!current || current.provider === 'unsupported') return;
  const timeframes = [
    ...(current.timeframes ?? []).filter((result) => result.timeframe !== timeframe),
    { timeframe, testType: 'chart_request' as const, environment: config.appEnvironment, status: 'error' as const, checkedAt: Date.now(), errorCategory, reason: `Provider check failed (${errorCategory}).` },
  ];
  const aggregateStatus = aggregateAvailability(timeframes);
  statuses.set(symbol, {
    ...current,
    status: aggregateStatus,
    checkedAt: Date.now(),
    reason: aggregateStatus === 'partially_verified'
      ? 'Some required timeframes are verified; others still need checks.'
      : aggregateStatus === 'error' ? 'Provider checks failed; retry after resolving the reported errors.'
        : current.reason,
    timeframes,
  });
}

// Restore unknown-by-default process state between isolated availability tests.
export function resetMarketAvailabilityForTests(): void {
  healthCheckedAt.clear();
  nextHealthCheckAt = 0;
  for (const market of getCanonicalMarketUniverse().filter((instrument) => instrument.isActive)) {
    const current = statuses.get(market.symbol)!;
    statuses.set(market.symbol, { ...current, status: 'unverified', checkedAt: null, timeframes: undefined,
      reason: current.provider === 'unsupported' ? `No shared candle adapter is configured for ${market.provider}.` : 'No successful provider check has been recorded in this backend process.' });
  }
}

export async function probeAllMarkets(
  symbols: readonly string[],
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<MarketAvailability[]> {
  if (probeInProgress) throw new MarketProbeInProgressError();
  const configuredMarkets = getCanonicalMarketUniverse()
    .filter((market) => market.isActive && isProviderSupportedMarket(market) && symbols.includes(market.symbol));
  probeInProgress = (async () => {
    for (const market of configuredMarkets) {
      const timeframes: TimeframeProbeResult[] = [];
      for (const timeframe of requiredTimeframes) {
        await sleep(marketProbeSpacingMs());
        try {
          const result = await probeMarketData(market.symbol, timeframe, 60);
          const enoughClosed = result.closedCandleCount >= 50;
          const fresh = !result.stale;
          timeframes.push({
            timeframe,
            status: !fresh ? 'stale' : enoughClosed ? 'verified' : result.candleCount > 0 ? 'partially_verified' : 'unverified',
            testType: 'provider_probe',
            environment: config.appEnvironment,
            checkedAt: Date.now(),
            candleCount: result.candleCount,
            closedCandleCount: result.closedCandleCount,
            latestClosedCandleAt: result.latestClosedCandleAt,
            ageMs: result.ageMs,
            reason: !fresh ? 'Latest closed candle exceeds the configured freshness threshold.'
              : !enoughClosed ? `Only ${result.closedCandleCount} closed candles were returned; 50 are required.` : undefined,
          });
        } catch (error) {
          const isMissing = error instanceof MarketDataProviderError && error.status === 404;
          const errorCategory = error instanceof MarketDataProviderError && error.status === 429 ? 'rate-limited'
            : error instanceof Error && /timeout|timed out/i.test(error.message) ? 'timeout'
              : error instanceof Error && /returned no candles|empty or invalid/i.test(error.message) ? 'invalid-or-empty-data'
                : 'provider-or-validation-error';
          timeframes.push({
            timeframe,
            status: isMissing ? 'unavailable' : 'error',
            testType: 'provider_probe',
            environment: config.appEnvironment,
            checkedAt: Date.now(),
            errorCategory: isMissing ? undefined : errorCategory,
            reason: isMissing ? 'Provider reports this instrument or timeframe is unavailable.' : `Provider check failed (${errorCategory}).`,
          });
        }
      }
      const status = aggregateAvailability(timeframes);
      const support = providerSupport(market);
      statuses.set(market.symbol, {
        symbol: market.symbol,
        provider: (support.provider ?? 'unsupported') as MarketDataProvider | 'unsupported',
        sourceInstrument: support.sourceSymbol ?? market.symbol,
        status,
        checkedAt: Date.now(),
        reason: status === 'verified' ? undefined
          : status === 'unavailable' ? 'Provider reports this instrument or timeframe unavailable.'
            : status === 'partially_verified' ? 'Some required timeframes are verified; others still need checks.'
              : status === 'stale' ? 'Latest checked market data is stale.'
                : status === 'error' ? 'Provider checks failed; retry after resolving the reported errors.'
                  : 'One or more required timeframes could not be verified.',
        timeframes,
      });
    }
    return getMarketAvailability();
  })().finally(() => { probeInProgress = null; });
  return probeInProgress;
}
