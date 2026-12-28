// Authenticated endpoints expose only the caller's own server-executed paper runs.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getMarket, isSupportedProductMarket } from '../../../src/lib/markets';
import { isProviderSupportedMarket } from '../../../src/lib/marketCapabilities';
import { config } from '../config';
import { getSupabaseClient, getSupabaseClientWithToken } from '../db';
import { isMarketAccessBlocked } from '../services/marketRestrictions';
import { resolveExecutionCostRates, traderConfig } from '../trader/config';

const createRunSchema = z.object({
  strategy: z.literal('trend-pullback'), symbol: z.string().regex(/^[A-Z0-9/._-]{3,20}$/),
  timeframe: z.literal('15m'), start: z.string().datetime({ offset: true }), end: z.string().datetime({ offset: true }),
  feeRate: z.number().min(0).max(0.05).optional(),
  slippageRate: z.number().min(0).max(0.05).optional(),
  initialEquity: z.number().min(100).max(100_000_000).default(traderConfig.TRADER_STARTING_EQUITY),
  riskPercent: z.number().min(0.01).max(5).default(traderConfig.RISK_PER_TRADE_PCT),
  stopAtrMultiple: z.number().min(0.25).max(5).default(1),
  targetR: z.number().min(traderConfig.MIN_RR).max(10).default(traderConfig.MIN_RR),
  trailingStopEnabled: z.boolean().default(true),
  timeStopBars: z.number().int().min(1).max(2000).default(traderConfig.TIME_STOP_BARS),
  // Run the extra deterministic baseline only when a user explicitly requests it.
  randomBaseline: z.boolean().default(false),
}).strict().superRefine((value, context) => {
  const start = Date.parse(value.start); const end = Date.parse(value.end);
  if (start >= end) context.addIssue({ code: 'custom', path: ['end'], message: 'End must be after start.' });
  if (end - start > 180 * 86_400_000) context.addIssue({ code: 'custom', path: ['end'], message: 'Requested range cannot exceed 180 days.' });
});
const runIdSchema = z.string().uuid();

export async function backtestRoutes(app: FastifyInstance) {
  // Return the actual server defaults so the UI never invents market costs or risk values.
  app.get('/api/v1/backtests/defaults/:symbol', { preHandler: app.requireAdmin,
    config: { rateLimit: { max: config.marketRateLimitMax, timeWindow: config.rateLimitWindowMs } } }, async (request, reply) => {
    const symbol = (request.params as { symbol: string }).symbol;
    const market = getMarket(symbol);
    if (!market || !market.isActive || !isSupportedProductMarket(market) || !isProviderSupportedMarket(market)) {
      return reply.code(400).send({ error: 'This market is not available for paper backtests.' });
    }
    if (await isMarketAccessBlocked(symbol)) return reply.code(403).send({ error: 'Market access is disabled by an administrator.' });
    const costs = resolveExecutionCostRates(symbol);
    return { symbol, initialEquity: traderConfig.TRADER_STARTING_EQUITY, riskPercent: traderConfig.RISK_PER_TRADE_PCT,
      feeRate: costs.feeRatePerSide, slippageRate: costs.slippageRatePerSide,
      minTargetR: traderConfig.MIN_RR, timeStopBars: traderConfig.TIME_STOP_BARS,
      minimumTradesForStats: traderConfig.MIN_TRADES_FOR_STATS, timeframe: '15m' };
  });

  app.post('/api/v1/backtests', { preHandler: app.requireAdmin,
    config: { rateLimit: { max: 5, timeWindow: config.rateLimitWindowMs } } }, async (request, reply) => {
    const parsed = createRunSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid backtest request.', details: parsed.error.issues.map(({ path, message }) => ({ path, message })) });
    const market = getMarket(parsed.data.symbol);
    if (!market || !market.isActive || !isSupportedProductMarket(market) || !isProviderSupportedMarket(market)) {
      return reply.code(400).send({ error: 'This market is not available for paper backtests.' });
    }
    if (await isMarketAccessBlocked(parsed.data.symbol)) return reply.code(403).send({ error: 'Market access is disabled by an administrator.' });
    try {
      const costs = resolveExecutionCostRates(parsed.data.symbol);
      const requestWithCosts = {
        ...parsed.data,
        feeRate: parsed.data.feeRate ?? costs.feeRatePerSide,
        slippageRate: parsed.data.slippageRate ?? costs.slippageRatePerSide,
      };
      const { data, error } = await getSupabaseClient().rpc('enqueue_backtest_run', {
        p_user_id: request.authenticatedUserId!,
        p_request: requestWithCosts,
      });
      if (error?.code === '54000') return reply.code(429).send({ error: 'You already have the maximum number of active backtests.' });
      if (error || typeof data !== 'string') {
        request.log.error({ code: error?.code }, 'Backtest run could not be queued.');
        return reply.code(503).send({ error: 'Backtest service is unavailable.' });
      }
      return reply.code(202).send({ id: data, status: 'queued' });
    } catch {
      return reply.code(503).send({ error: 'Backtest service is unavailable.' });
    }
  });

  app.get('/api/v1/backtests', { preHandler: app.requireAdmin,
    config: { rateLimit: { max: config.marketRateLimitMax, timeWindow: config.rateLimitWindowMs } } }, async (request, reply) => {
    if (!request.accessToken) return reply.code(401).send({ error: 'Authentication required.' });
    const { data, error } = await getSupabaseClientWithToken(request.accessToken).from('backtest_runs')
      .select('id,request,status,progress,result,error_code,created_at,started_at,finished_at,updated_at')
      .order('created_at', { ascending: false }).limit(50);
    if (error) return reply.code(503).send({ error: 'Backtest history is unavailable.' });
    return { runs: data ?? [] };
  });

  app.get<{ Params: { id: string } }>('/api/v1/backtests/:id', { preHandler: app.requireAdmin,
    config: { rateLimit: { max: config.marketRateLimitMax, timeWindow: config.rateLimitWindowMs } } }, async (request, reply) => {
    if (!request.accessToken) return reply.code(401).send({ error: 'Authentication required.' });
    if (!runIdSchema.safeParse(request.params.id).success) return reply.code(404).send({ error: 'Backtest run not found.' });
    const { data, error } = await getSupabaseClientWithToken(request.accessToken).from('backtest_runs')
      .select('id,request,status,progress,result,error_code,created_at,started_at,finished_at,updated_at')
      .eq('id', request.params.id).maybeSingle();
    if (error) return reply.code(503).send({ error: 'Backtest history is unavailable.' });
    if (!data) return reply.code(404).send({ error: 'Backtest run not found.' });
    return data;
  });

  app.post<{ Params: { id: string } }>('/api/v1/backtests/:id/cancel', { preHandler: app.requireAdmin,
    config: { rateLimit: { max: config.marketRateLimitMax, timeWindow: config.rateLimitWindowMs } } }, async (request, reply) => {
    if (!runIdSchema.safeParse(request.params.id).success) return reply.code(404).send({ error: 'Backtest run not found.' });
    const { data, error } = await getSupabaseClient().rpc('cancel_backtest_run', {
      p_id: request.params.id, p_user_id: request.authenticatedUserId!,
    });
    if (error) return reply.code(503).send({ error: 'Backtest cancellation is unavailable.' });
    if (!data) return reply.code(404).send({ error: 'Backtest run not found.' });
    return { id: request.params.id, status: data };
  });
}
