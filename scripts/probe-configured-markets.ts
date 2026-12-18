import { config } from '../backend/src/config';
import { fetchMarketData, MarketDataProviderError } from '../backend/src/services/marketDataService';
import { getBinanceUsMarkets } from '../backend/src/services/binanceUsMarketData';
import { getCanonicalMarketUniverse } from '../src/lib/markets';
import { PROVIDER_CAPABILITIES, providerSupport, supportsTimeframe } from '../src/lib/marketCapabilities';
import { TIMEFRAMES, type Timeframe } from '../src/lib/types';
import { selectClosedCandles, candleSeconds } from '../backend/src/trader/candle-math';
import { traderConfig } from '../backend/src/trader/config';
import { hasFreshClosedCandleData } from '../backend/src/trader/market-data-quality';

const allTimeframes = process.argv.includes('--all-timeframes') || process.env.MARKET_PROBE_ALL_TIMEFRAMES === 'true';
const requestedTimeframes = (process.env.MARKET_PROBE_TIMEFRAMES ?? '1h')
  .split(',').map((value) => value.trim()).filter(Boolean);
const minimumClosedCandles = 50;
const summary = { checked: 0, verified: 0, stale: 0, unavailable: 0, error: 0, blocked: 0 };
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function providerKeyConfigured(provider: string): boolean {
  if (provider === 'massive') return Boolean(config.massiveApiKey);
  if (provider === 'twelvedata') return Boolean(config.twelveDataApiKey);
  if (provider === 'binanceus') return true; // Public market-data endpoints do not require an API key.
  return false;
}

function minimumProviderInterval(provider: string): number {
  const configured = provider === 'massive'
    ? process.env.MARKET_PROBE_MASSIVE_INTERVAL_MS
    : provider === 'twelvedata'
      ? process.env.MARKET_PROBE_TWELVEDATA_INTERVAL_MS
      : process.env.MARKET_PROBE_BINANCE_INTERVAL_MS;
  const fallback = provider === 'massive' ? 12_000 : provider === 'twelvedata' ? 8_000 : 250;
  const parsed = configured === undefined ? fallback : Number(configured);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

async function discoverDynamicMarkets(): Promise<void> {
  try {
    const discovered = await getBinanceUsMarkets();
    console.log(JSON.stringify({ type: 'discovery', provider: 'binanceus', status: 'ok', discoveredUsdSpotMarkets: discovered.length }));
  } catch (error) {
    console.log(JSON.stringify({ type: 'discovery', provider: 'binanceus', status: 'error',
      reason: error instanceof Error ? error.message : 'Binance.US discovery failed.' }));
  }
}

async function main(): Promise<void> {
  await discoverDynamicMarkets();
  const universe = getCanonicalMarketUniverse().filter((market) => market.isActive);
  const configuredTimeframes = allTimeframes
    ? TIMEFRAMES.map(({ value }) => value)
    : requestedTimeframes;
  if (!configuredTimeframes.length) throw new Error('Set MARKET_PROBE_TIMEFRAMES to at least one timeframe.');

  console.log(JSON.stringify({
    type: 'probe-start',
    mode: allTimeframes ? 'all-supported-timeframes' : 'all-instruments-selected-timeframes',
    activeInstruments: universe.length,
    minimumClosedCandles,
    requestedTimeframes: configuredTimeframes,
    checkedAt: new Date().toISOString(),
  }));

  for (const market of universe) {
    const support = providerSupport(market);
    if (!support.supported || !support.provider || !support.sourceSymbol) {
      summary.blocked += 1;
      console.log(JSON.stringify({ type: 'instrument', symbol: market.symbol, marketType: market.marketType,
        provider: market.provider, status: 'blocked', reason: support.reason }));
      continue;
    }
    if (!providerKeyConfigured(support.provider)) {
      summary.blocked += 1;
      console.log(JSON.stringify({ type: 'instrument', symbol: market.symbol, marketType: market.marketType,
        provider: support.provider, sourceInstrument: support.sourceSymbol, status: 'blocked',
        reason: `Missing server-side credential for ${support.provider}.` }));
      continue;
    }

    const capabilityTimeframes = PROVIDER_CAPABILITIES[support.provider].timeframes;
    const timeframes = configuredTimeframes.filter((value): value is Timeframe =>
      TIMEFRAMES.some((item) => item.value === value)
      && capabilityTimeframes.includes(value)
      && supportsTimeframe(market, value));
    if (!timeframes.length) {
      summary.blocked += 1;
      console.log(JSON.stringify({ type: 'instrument', symbol: market.symbol, provider: support.provider,
        sourceInstrument: support.sourceSymbol, status: 'blocked', reason: 'No requested timeframe is supported by this instrument adapter.' }));
      continue;
    }

    for (const timeframe of timeframes) {
      summary.checked += 1;
      const checkedAt = new Date().toISOString();
      try {
        const series = await fetchMarketData(market.symbol, timeframe, minimumClosedCandles + 10);
        const closed = selectClosedCandles(series.candles, timeframe, Date.now(), traderConfig.CLOSE_GRACE_MS);
        const latestClosed = closed.at(-1);
        const ageMs = latestClosed
          ? Math.max(0, Date.now() - (latestClosed.time + candleSeconds(timeframe, latestClosed.time)) * 1000)
          : null;
        const stale = series.stale || !hasFreshClosedCandleData(
          series.candles, timeframe, Date.now(), config.marketDataMaxStaleTtlMultiplier, market,
        );
        const verified = !stale && closed.length >= minimumClosedCandles;
        const status = verified ? 'verified' : stale ? 'stale' : 'insufficient-history';
        if (verified) summary.verified += 1;
        else if (stale) summary.stale += 1;
        else summary.error += 1;
        console.log(JSON.stringify({
          type: 'timeframe', symbol: market.symbol, marketType: market.marketType,
          provider: series.dataset.provider, sourceInstrument: series.dataset.sourceInstrument,
          quoteCurrency: series.dataset.quoteCurrency, timeframe, status,
          candleCount: series.candles.length, closedCandleCount: closed.length,
          minimumClosedCandles,
          latestClosedCandleAt: latestClosed ? new Date(latestClosed.time * 1000).toISOString() : null,
          ageMs, stale, fetchedAt: new Date(series.fetchedAt).toISOString(), checkedAt,
          datasetId: series.dataset.id,
        }));
      } catch (error) {
        const providerStatus = error instanceof MarketDataProviderError ? error.status : undefined;
        const message = error instanceof Error ? error.message : '';
        const errorCategory = providerStatus === 429 ? 'rate-limited'
          : providerStatus === 404 ? 'provider-instrument-or-timeframe-not-found'
            : /timeout|timed out/i.test(message) ? 'timeout'
              : /returned no candles/i.test(message) ? 'empty-candle-series'
                : /mismatched instrument metadata/i.test(message) ? 'instrument-mismatch'
                  : /empty or invalid response/i.test(message) ? 'invalid-provider-payload'
                    : 'transport-or-validation-error';
        const status = providerStatus === 404 ? 'unavailable' : 'error';
        if (status === 'unavailable') summary.unavailable += 1;
        else summary.error += 1;
        console.log(JSON.stringify({
          type: 'timeframe', symbol: market.symbol, marketType: market.marketType,
          provider: support.provider, sourceInstrument: support.sourceSymbol,
          timeframe, status, providerStatus, errorCategory, checkedAt,
        }));
      }
      await sleep(minimumProviderInterval(support.provider));
    }
  }

  console.log(JSON.stringify({ type: 'probe-summary', ...summary, activeInstruments: universe.length,
    mode: allTimeframes ? 'all-supported-timeframes' : 'all-instruments-selected-timeframes',
    completedAt: new Date().toISOString() }));
  if (summary.blocked || summary.stale || summary.unavailable || summary.error) process.exitCode = 1;
}

main().catch((error) => {
  console.error(JSON.stringify({ type: 'probe-fatal', reason: error instanceof Error ? error.message : 'Unknown probe failure.' }));
  process.exitCode = 1;
});
