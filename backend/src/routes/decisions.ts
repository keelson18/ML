import { analyze } from '../services/decisionService';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { getMarketAvailability } from '../services/marketAvailability';
import { getMarket } from '../../../src/lib/markets';
import { providerSupport } from '../../../src/lib/marketCapabilities';
import { TIMEFRAMES, type Candle, type Timeframe } from '../../../src/lib/types';
import { config } from '../config.js';
import { BoundedMap, WindowLimiter } from '../utils/limits';
import { selectClosedCandles } from '../trader/candle-math';
import { hasFreshClosedCandleData } from '../trader/market-data-quality';
import { traderConfig } from '../trader/config';
import { getSupabaseClientWithToken } from '../db';
import { appendAiLearningJournalEvent } from '../services/aiLearningJournal';
import { fetchMLPrediction } from '../services/mlPredictionService';
import { fingerprintCandleDataset } from '../../../shared/candle-dataset';
import type { MLPrediction } from '../../../src/lib/types';

const VALID_TIMEFRAMES = new Set<string>(TIMEFRAMES.map((t) => t.value));
const SYMBOL_PATTERN = /^[A-Z0-9._-]{1,20}$/;
const ANALYSIS_CANDLES = 1000;
const MIN_ANALYSIS_CANDLES = 60;
const MAX_CACHED_DECISIONS = 200;
const MAX_RESEARCH_FINDINGS = 8;

interface ResearchContext {
  status: 'used' | 'not_applicable' | 'unavailable';
  authoritative: false;
  note: string;
  items: Array<{ id: string; version: string; title: string; content: string; tags: string[]; confidence: number }>;
}

async function getApprovedResearchContext(accessToken: string, symbol: string, timeframe: Timeframe): Promise<ResearchContext> {
  try {
    const { data, error } = await getSupabaseClientWithToken(accessToken).from('knowledge_nodes')
      .select('id,node_type,title,content,tags,confidence,version')
      .eq('status', 'approved').order('updated_at', { ascending: false }).limit(100);
    if (error) throw new Error('Approved knowledge query failed.');
    const market = getMarket(symbol);
    const applies = new Set([symbol.toLowerCase(), timeframe.toLowerCase(), market?.marketType.toLowerCase() ?? '', 'global', 'all_markets']);
    const items = (data ?? []).filter((row) => {
      const tags = Array.isArray(row.tags) ? row.tags.filter((tag): tag is string => typeof tag === 'string') : [];
      return tags.some((tag) => applies.has(tag.trim().toLowerCase()));
    }).slice(0, MAX_RESEARCH_FINDINGS).map((row) => ({
      id: String(row.id),
      version: String(row.version),
      title: String(row.title).slice(0, 200),
      content: String(row.content).slice(0, 2000),
      tags: Array.isArray(row.tags) ? row.tags.filter((tag): tag is string => typeof tag === 'string').slice(0, 30) : [],
      confidence: Number.isFinite(Number(row.confidence)) ? Math.min(1, Math.max(0, Number(row.confidence))) : 0,
    }));
    return {
      status: items.length ? 'used' : 'not_applicable',
      authoritative: false,
      note: items.length
        ? 'Approved knowledge is shown as supplementary context; it does not change the decision, confidence, or risk gates.'
        : 'No approved knowledge tagged for this instrument, timeframe, or market category was found.',
      items,
    };
  } catch {
    return {
      status: 'unavailable',
      authoritative: false,
      note: 'Approved knowledge could not be loaded. Current market analysis continues without it.',
      items: [],
    };
  }
}

interface DecisionRequest {
  symbol?: unknown;
  timeframe?: unknown;
  candles?: unknown;
  candlesByTimeframe?: unknown;
  seriesRevision?: unknown;
}

function validateDecisionRequest(body: DecisionRequest | undefined): { symbol: string; timeframe: Timeframe; candles: Candle[]; candlesByTimeframe?: Partial<Record<'1h' | '4h' | '1d', Candle[]>>; seriesRevision: number } | string {
  if (!body || typeof body !== 'object') return 'Request body is required.';
  if (typeof body.symbol !== 'string' || !SYMBOL_PATTERN.test(body.symbol)) return 'Invalid symbol.';
  if (typeof body.timeframe !== 'string' || !VALID_TIMEFRAMES.has(body.timeframe)) return 'Invalid timeframe.';
  if (!Array.isArray(body.candles) || body.candles.length < MIN_ANALYSIS_CANDLES || body.candles.length > ANALYSIS_CANDLES) return `Provide between ${MIN_ANALYSIS_CANDLES} and ${ANALYSIS_CANDLES} chart candles.`;
  if (!Number.isSafeInteger(body.seriesRevision) || Number(body.seriesRevision) < 1) return 'Invalid chart series revision.';
  let previousTime = -Infinity;
  for (const item of body.candles) {
    if (!item || typeof item !== 'object') return 'Invalid chart candle.';
    const candle = item as Partial<Candle>;
    if (!Number.isSafeInteger(candle.time) || (candle.time as number) <= 0
      || (candle.closeTime !== undefined && (!Number.isSafeInteger(candle.closeTime) || (candle.closeTime as number) <= (candle.time as number)))
      || ![candle.open, candle.high, candle.low, candle.close, candle.volume].every(Number.isFinite)
      || (candle.closeTime !== undefined && !Number.isFinite(candle.closeTime))
      || (candle.time as number) <= previousTime
      || (candle.open as number) <= 0 || (candle.high as number) <= 0 || (candle.low as number) <= 0 || (candle.close as number) <= 0
      || (candle.volume as number) < 0
      || (candle.high as number) < Math.max(candle.open as number, candle.close as number, candle.low as number)
      || (candle.low as number) > Math.min(candle.open as number, candle.close as number, candle.high as number)) return 'Chart candles must be finite, ordered OHLCV records.';
    previousTime = candle.time as number;
  }
  const market = getMarket(body.symbol);
  if (!market) return 'Unknown market symbol.';
  const support = providerSupport(market);
  if (!support.supported) return `This market is not supported by a configured provider adapter. ${support.reason}`;
  const availability = getMarketAvailability().find((candidate) => candidate.symbol === body.symbol);
  if (!availability) return 'Market is not configured for verification.';
  if (availability.status === 'unavailable') return 'Market is unavailable from the configured provider.';
  let candlesByTimeframe: Partial<Record<'1h' | '4h' | '1d', Candle[]>> | undefined;
  if (body.candlesByTimeframe !== undefined) {
    if (!body.candlesByTimeframe || typeof body.candlesByTimeframe !== 'object' || Array.isArray(body.candlesByTimeframe)) return 'Invalid higher-timeframe candle series.';
    candlesByTimeframe = {};
    for (const timeframe of ['1h', '4h', '1d'] as const) {
      const series = (body.candlesByTimeframe as Record<string, unknown>)[timeframe];
      if (series === undefined) continue;
      if (!Array.isArray(series) || series.length < 50 || series.length > ANALYSIS_CANDLES) return `Invalid ${timeframe} candle series.`;
      let previousHtfTime = -Infinity;
      for (const item of series) {
        if (!item || typeof item !== 'object') return `Invalid ${timeframe} candle series.`;
        const candle = item as Candle;
        if (![candle.time, candle.open, candle.high, candle.low, candle.close, candle.volume].every(Number.isFinite)
          || !Number.isSafeInteger(candle.time) || candle.time <= previousHtfTime
          || [candle.open, candle.high, candle.low, candle.close].some((price) => price <= 0) || candle.volume < 0
          || candle.high < Math.max(candle.open, candle.close, candle.low) || candle.low > Math.min(candle.open, candle.close, candle.high)) return `Invalid ${timeframe} candle series.`;
        previousHtfTime = candle.time;
      }
      candlesByTimeframe[timeframe] = series as Candle[];
    }
  }
  return { symbol: body.symbol, timeframe: body.timeframe as Timeframe, candles: body.candles as Candle[], candlesByTimeframe, seriesRevision: body.seriesRevision as number };
}

export async function decisionRoutes(app: FastifyInstance, scheduler: { getSnapshot: () => unknown }) {
  const analysisRequestLimiter = new WindowLimiter(config.analyzeRateLimitMax, config.rateLimitWindowMs);
  const decisionCache = new BoundedMap<unknown>(MAX_CACHED_DECISIONS);

  const handler = async (request: FastifyRequest<{ Body: DecisionRequest }>, reply: FastifyReply) => {
    if (!request.authenticatedUserId) return reply.code(401).send({ error: 'Authentication required' });
    if (!request.accessToken) return reply.code(401).send({ error: 'Authentication required' });
    const userId = request.authenticatedUserId;
    const parsed = validateDecisionRequest(request.body);
    if (typeof parsed === 'string') {
      request.log.warn({ userId, reason: parsed }, 'rejected invalid analyze input');
      return reply.code(400).send({ error: parsed });
    }
    const { symbol, timeframe } = parsed;

    const { candles: chartCandles, seriesRevision } = parsed;
    const now = Date.now();
    const candles = selectClosedCandles(chartCandles, timeframe, now);
    const latestClosed = candles.at(-1);
    if (!latestClosed || !hasFreshClosedCandleData(chartCandles, timeframe, now + traderConfig.CLOSE_GRACE_MS, config.marketDataMaxStaleTtlMultiplier, getMarket(symbol))) {
      return reply.code(503).send({ error: 'Fresh market data is unavailable; analysis is blocked.' });
    }
    if (candles.length < MIN_ANALYSIS_CANDLES) return reply.code(400).send({ error: 'Not enough closed candles for analysis.' });

    const lastClosedTime = candles[candles.length - 1].time;
    const candleDatasetId = await fingerprintCandleDataset(symbol, timeframe, candles);
    // Idempotency is keyed to the completed market bar. Chart revisions may advance
    // as the forming bar changes without creating a new decision cycle.
    const cacheKey = `${userId}:${symbol}:${timeframe}:${lastClosedTime}`;
    const cached = decisionCache.get(cacheKey);
    if (cached) return { ...(cached as object), cached: true };

    if (!analysisRequestLimiter.consume(userId)) {
      request.log.warn({ userId }, 'decision analysis request rate limit exceeded');
      return reply.code(429).send({ error: 'Analysis is busy. Try again shortly.' });
    }
    try {
      let mlPrediction: MLPrediction | undefined;
      try {
        mlPrediction = await fetchMLPrediction(symbol, timeframe, request.accessToken, candles);
      } catch (error) {
        request.log.warn({ symbol, timeframe, reason: error instanceof Error ? error.message : 'unknown' },
          'validated ML prediction unavailable; deterministic analysis will continue');
      }
      const result = await analyze({
        symbol,
        timeframe,
        candles,
        candlesByTimeframe: parsed.candlesByTimeframe,
        candleClosure: 'verified_closed',
        dataState: 'ready',
        dataSource: {
          provider: 'authenticated-chart-series',
          fetchedAt: Date.now(),
          datasetId: candleDatasetId,
          marketType: getMarket(symbol)!.marketType,
        },
        ml: mlPrediction ? {
          prediction: mlPrediction,
          featureSnapshot: mlPrediction.feature_snapshot,
          datasetId: mlPrediction.dataset_id,
        } : undefined,
      });
      const researchContext = await getApprovedResearchContext(request.accessToken, symbol, timeframe);
      if (researchContext.status === 'unavailable') {
        request.log.warn({ userId, symbol, timeframe }, 'approved research context unavailable; analysis continued without it');
      }
      let journalStatus: 'recorded' | 'failed' = 'recorded';
      try {
        await appendAiLearningJournalEvent({
          eventKey: `trade-analysis:${request.id}`,
          userId,
          eventType: 'trade_analysis_completed',
          title: `Trade analysis completed for ${symbol}`,
          detail: researchContext.status === 'used'
            ? 'Market analysis completed; approved knowledge was attached separately as non-authoritative supplementary context.'
            : `Market analysis completed with research context status: ${researchContext.status}.`,
          symbol,
          timeframe,
          sourceService: 'decision-api',
          correlationId: request.id,
          relatedRecords: { includedKnowledgeIds: researchContext.items.map((item) => item.id) },
          evidence: {
            provider: 'authenticated-chart-series',
            datasetId: candleDatasetId,
            seriesRevision,
            closedCandles: candles.length,
            trendSnapshot: result.decision.result.decisionTrace.trendSnapshot,
            researchStatus: researchContext.status,
            researchIsNonAuthoritative: true,
            riskGatesUnchanged: true,
          },
        });
      } catch {
        journalStatus = 'failed';
        request.log.error({ userId, symbol, timeframe, correlationId: request.id }, 'trade analysis journal persistence failed');
      }
      const response = { ...result, researchContext, journalStatus, cached: false, seriesRevision, candleTime: lastClosedTime };
      decisionCache.set(cacheKey, response);
      return response;
    } catch (error) {
      request.log.error({ err: error, userId }, 'decision analysis failed');
      return reply.code(500).send({ error: 'Analysis failed.' });
    }
  };
  // The client legitimately sends up to 1000 chart candles plus three
  // higher-timeframe series (each capped at ANALYSIS_CANDLES by the validator);
  // 256 KB rejected valid payloads with 413 before validation ran.
  const analyzeOptions = { onRequest: app.requireAuth, bodyLimit: 2 * 1024 * 1024 };
  app.post<{ Body: DecisionRequest }>('/api/v1/decisions/analyze', analyzeOptions, handler);
  app.post<{ Body: DecisionRequest }>('/api/v1/analyze', analyzeOptions, handler);

  app.get('/api/v1/autonomy/status', { preHandler: app.requireAuth }, async () => scheduler.getSnapshot());
}
