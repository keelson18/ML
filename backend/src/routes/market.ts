import type { FastifyInstance } from 'fastify';
import { getMarket, isSupportedProductMarket } from '../../../src/lib/markets';
import { config } from '../config';
import { getBinanceUsDiagnostics, fetchBinanceUsTicker, fetchMarketData, getBinanceUsMarkets, getBinanceUsMarket, isTimeframe, MarketDataProviderError } from '../services/marketDataService';
import { PROVIDER_CAPABILITIES } from '../../../src/lib/marketCapabilities';
import { getLiveFeedDiagnostics } from '../live/register-stream';
import { recordProviderTimeframeAvailability, recordProviderTimeframeError, recordProviderUnavailable } from '../services/marketAvailability';
import { isMarketAccessBlocked } from '../services/marketRestrictions';
import { formatServerTiming } from '../utils/server-timing';
import { candleSeconds, selectClosedCandles } from '../trader/candle-math';
import { traderConfig } from '../trader/config';
import { getSymbolLiveTickAt } from '../live/register-stream';
import { deriveMarketDataStatus } from '../services/market-data-status';
import { marketContextEngine } from '../engines/market-context-engine';
import { TREND_ENSEMBLE_CONFIG } from '../../../src/lib/trend';
import { getProviderLicensingRegister } from '../../../src/lib/providerLicensing';

export async function marketRoutes(app: FastifyInstance) {
  app.get('/api/v1/admin/market/providers', { preHandler: app.requireAdmin }, async () => {
    const binance = await getBinanceUsDiagnostics();
    return { providers: PROVIDER_CAPABILITIES, licensing: getProviderLicensingRegister(), trendIntelligence: { schemaVersion: '1.0.0', configVersion: TREND_ENSEMBLE_CONFIG.version,
      timeframe: 'per-request', dimensions: ['direction', 'strength', 'regime', 'volatility', 'phase'], confidenceSemantics: 'evidence_score_not_calibrated_probability' }, binanceUs: { ...binance,
      liveStreamEnabled: true,
      liveStream: getLiveFeedDiagnostics()?.find((feed) => feed.feed === 'binanceus') ?? { status: 'disabled', lastTickAt: null },
    } };
  });
  app.get('/api/v1/market/binance-us/symbols', { preHandler: app.requireAuth }, async (_request, reply) => {
    try { return { markets: await getBinanceUsMarkets() }; }
    catch { return reply.code(502).send({ error: 'Binance.US symbol discovery is unavailable.' }); }
  });
  app.get<{ Params: { symbol: string } }>('/api/v1/market/binance-us/ticker/:symbol', { preHandler: app.requireAuth }, async (request, reply) => {
    try { return await fetchBinanceUsTicker(request.params.symbol); }
    catch { return reply.code(502).send({ error: 'Binance.US ticker data is unavailable for this exact symbol.' }); }
  });
  app.get<{ Params: { symbol: string }; Querystring: { timeframe?: string; limit?: string } }>('/api/v1/market/candles/:symbol', {
    preHandler: app.requireAuth,
    config: { rateLimit: { max: config.marketRateLimitMax, timeWindow: config.rateLimitWindowMs } },
  }, async (request, reply) => {
    const started = performance.now();
    const { symbol } = request.params;
    const timeframe = request.query.timeframe ?? '15m';
    const limit = request.query.limit === undefined ? 500 : Number(request.query.limit);

    let market = getMarket(symbol);
    if (!market) {
      try { market = await getBinanceUsMarket(symbol); }
      catch { return reply.code(502).send({ error: 'Binance.US symbol discovery is unavailable.' }); }
    }
    if (!market) return reply.code(400).send({ error: 'Unknown market symbol.' });
    if (!isSupportedProductMarket(market)) {
      return reply.code(400).send({ error: 'This market is outside the supported product scope.' });
    }
    if (!isTimeframe(timeframe)) return reply.code(400).send({ error: 'Invalid timeframe.' });
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
      return reply.code(400).send({ error: 'Limit must be an integer between 1 and 1000.' });
    }
    if (await isMarketAccessBlocked(symbol)) return reply.code(403).send({ error: 'Market access is disabled by an administrator.' });
    try {
      const providerStarted = performance.now();
      const series = await fetchMarketData(symbol, timeframe, limit);
      const liveTickAt = getSymbolLiveTickAt(symbol);
      const marketDataState = deriveMarketDataStatus({ market, stale: series.stale, liveTickAt, fetchedAt: series.fetchedAt, hasCandles: series.candles.length > 0 });
      const providerMs = performance.now() - providerStarted;
      const closedCandles = selectClosedCandles(series.candles, timeframe, Date.now(), traderConfig.CLOSE_GRACE_MS);
      const trendSnapshot = marketContextEngine.analyze({
        inputContextId: `${symbol}:${timeframe}:${series.identity.datasetId}`,
        symbol,
        timeframe,
        candles: closedCandles,
        observedAt: Math.floor(Date.now() / 1000),
        dataState: series.stale ? 'stale' : 'ready',
        candleClosure: 'verified_closed',
        dataSource: { provider: series.identity.provider, fetchedAt: series.fetchedAt, datasetId: series.identity.datasetId, marketType: market.marketType },
      }).result.trend;
      const latestClosedCandle = closedCandles.at(-1);
      const ageMs = latestClosedCandle
        ? Math.max(0, Date.now() - latestClosedCandle.time * 1000 - candleSeconds(timeframe, latestClosedCandle.time) * 1000)
        : null;
      recordProviderTimeframeAvailability(symbol, timeframe, series.candles.length, closedCandles.length, latestClosedCandle ? new Date(latestClosedCandle.time * 1000).toISOString() : null, ageMs, series.stale);
      // Return a single server-derived freshness state; market closure is independent of feed freshness.
      const body = JSON.stringify({ symbol, timeframe, candles: series.candles, identity: series.identity, dataset: series.dataset, fetchedAt: series.fetchedAt, stale: series.stale, trendSnapshot,
        marketDataStatus: marketDataState.status, marketDataMode: marketDataState.mode, lastUpdateAt: marketDataState.lastUpdateAt,
        provenance: { provider: series.dataset.provider, sourceInstrument: series.dataset.sourceInstrument, datasetId: series.dataset.id, dataVersion: series.dataset.dataVersion },
      });
      const totalMs = performance.now() - started;
      reply.header('Server-Timing', formatServerTiming([{ name: 'provider', durationMs: providerMs }, { name: 'total', durationMs: totalMs }]));
      request.log.info({ route: 'candles', symbol, timeframe, limit, candles: series.candles.length, providerMs: Math.round(providerMs), totalMs: Math.round(totalMs), bytes: Buffer.byteLength(body) }, 'market candles served');
      return reply.type('application/json').send(body);
    } catch (error) {
      if (error instanceof MarketDataProviderError && error.status === 429) {
        recordProviderTimeframeError(symbol, timeframe, 'rate-limited');
        if (error.retryAfter) reply.header('Retry-After', error.retryAfter);
        request.log.warn({ symbol, timeframe, provider: error.provider, status: error.status }, 'market data provider rate limited request');
        return reply.code(429).send({ error: 'Market data provider rate limit exceeded.' });
      }
      if (error instanceof MarketDataProviderError && error.status === 404) {
        recordProviderUnavailable(symbol, timeframe);
        return reply.code(404).send({ error: 'Market not available.' });
      }
      recordProviderTimeframeError(symbol, timeframe, error instanceof Error && /timeout|timed out/i.test(error.message) ? 'timeout' : 'provider-or-validation-error');
      const providerError = error instanceof MarketDataProviderError;
      request.log.error({
        reason: error instanceof Error ? error.message.replace(/https?:\/\/\S+/g, '[upstream URL redacted]') : 'Unknown error.',
        symbol,
        timeframe,
        provider: providerError ? error.provider : undefined,
        status: providerError ? error.status : undefined,
      }, 'market data request failed');
      return reply.code(502).send({ error: 'Market data unavailable.' });
    }
  });
}
