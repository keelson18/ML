import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { getSupabaseClientWithToken } from '../db';
import { summarizeSignalPerformance, type PerformanceOutcome, type PerformanceSignal } from '../services/signalPerformance';

const querySchema = z.object({
  status: z.enum(['detected', 'confirmed', 'active', 'invalidated', 'expired', 'outcome_recorded']).optional(),
  symbol: z.string().regex(/^[A-Z0-9._-]{1,20}$/).optional(),
  timeframe: z.enum(['1m', '3m', '5m', '15m', '30m', '1h', '4h', '1d', '1w', '1M']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
}).strict();
const idSchema = z.string().uuid();
const performanceQuerySchema = z.object({
  symbol: z.string().regex(/^[A-Z0-9._-]{1,20}$/).optional(),
  timeframe: z.enum(['1m', '3m', '5m', '15m', '30m', '1h', '4h', '1d', '1w', '1M']).optional(),
  assetClass: z.enum(['crypto', 'commodity', 'forex', 'index', 'stock']).optional(),
  strategy: z.string().trim().min(1).max(100).optional(),
  start: z.string().datetime().optional(),
  end: z.string().datetime().optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(1000),
}).strict();

export async function signalRoutes(app: FastifyInstance) {
  app.get('/api/v1/signals', { preHandler: app.requireAuth }, async (request, reply) => {
    if (!request.accessToken) return reply.code(401).send({ error: 'Authentication required.' });
    const parsed = querySchema.safeParse(request.query);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid signal query.' });
    const query = parsed.data;
    const client = getSupabaseClientWithToken(request.accessToken);
    let requestQuery = client.from('trading_signals').select('*', { count: 'exact' })
      .order('signal_time', { ascending: false }).range(query.offset, query.offset + query.limit - 1);
    if (query.status) requestQuery = requestQuery.eq('status', query.status);
    if (query.symbol) requestQuery = requestQuery.eq('symbol', query.symbol);
    if (query.timeframe) requestQuery = requestQuery.eq('timeframe', query.timeframe);
    const { data, error, count } = await requestQuery;
    if (error) {
      request.log.error({ code: error.code }, 'persisted signals could not be read');
      return reply.code(503).send({ error: 'Persisted signal history is unavailable. Verify the intelligence migration.' });
    }
    return { signals: data ?? [], count: count ?? 0, limit: query.limit, offset: query.offset };
  });

  app.get('/api/v1/signals/performance/summary', { preHandler: app.requireAuth }, async (request, reply) => {
    if (!request.accessToken) return reply.code(401).send({ error: 'Authentication required.' });
    const parsed = performanceQuerySchema.safeParse(request.query);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid performance query.' });
    const query = parsed.data;
    const client = getSupabaseClientWithToken(request.accessToken);
    let signalQuery = client.from('trading_signals')
      .select('id,symbol,asset_class,timeframe,direction,status,strategy_version,signal_time,expires_at')
      .order('signal_time', { ascending: false })
      .range(0, query.limit - 1);
    if (query.symbol) signalQuery = signalQuery.eq('symbol', query.symbol);
    if (query.timeframe) signalQuery = signalQuery.eq('timeframe', query.timeframe);
    if (query.assetClass) signalQuery = signalQuery.eq('asset_class', query.assetClass);
    if (query.start) signalQuery = signalQuery.gte('signal_time', query.start);
    if (query.end) signalQuery = signalQuery.lte('signal_time', query.end);
    const { data: signalRows, error: signalError } = await signalQuery;
    if (signalError) return reply.code(503).send({ error: 'Signal performance data is unavailable.' });
    let signals = (signalRows ?? []) as unknown as PerformanceSignal[];
    if (query.strategy) {
      const strategy = query.strategy.toLowerCase();
      signals = signals.filter((signal) => signal.strategy_version.toLowerCase().startsWith(`${strategy}:`));
    }
    if (!signals.length) {
      return {
        summary: summarizeSignalPerformance([], []),
        byAssetClass: [],
        byTimeframe: [],
        byStrategy: [],
      };
    }
    const signalIds = signals.map((signal) => signal.id);
    const { data: outcomeRows, error: outcomeError } = await client
      .from('signal_outcome_evaluations')
      .select('signal_id,observed_candle_time,move_pct,target_reached,invalidation_reached,completed,terminal_reason')
      .in('signal_id', signalIds);
    if (outcomeError) return reply.code(503).send({ error: 'Signal outcome performance data is unavailable.' });
    const outcomes = (outcomeRows ?? []).map((row) => ({
      ...row,
      move_pct: Number(row.move_pct),
    })) as unknown as PerformanceOutcome[];

    const summary = summarizeSignalPerformance(signals, outcomes);
    const groupBy = (values: readonly PerformanceSignal[], key: (signal: PerformanceSignal) => string) => {
      const keys = [...new Set(values.map(key))].sort();
      return keys.map((group) => {
        const groupSignals = values.filter((signal) => key(signal) === group);
        const ids = new Set(groupSignals.map((signal) => signal.id));
        return { key: group, ...summarizeSignalPerformance(groupSignals, outcomes.filter((outcome) => ids.has(outcome.signal_id))) };
      });
    };
    return {
      summary,
      byAssetClass: groupBy(signals, (signal) => signal.asset_class),
      byTimeframe: groupBy(signals, (signal) => signal.timeframe),
      byStrategy: groupBy(signals, (signal) => signal.strategy_version.split(':')[0] ?? 'unknown'),
    };
  });

  app.get<{ Params: { id: string } }>('/api/v1/signals/:id', { preHandler: app.requireAuth }, async (request, reply) => {
    if (!request.accessToken) return reply.code(401).send({ error: 'Authentication required.' });
    if (!idSchema.safeParse(request.params.id).success) return reply.code(400).send({ error: 'Invalid signal identifier.' });
    const client = getSupabaseClientWithToken(request.accessToken);
    const { data: signal, error } = await client.from('trading_signals').select('*').eq('id', request.params.id).maybeSingle();
    if (error) return reply.code(503).send({ error: 'Signal details are unavailable.' });
    if (!signal) return reply.code(404).send({ error: 'Signal not found.' });
    const [{ data: history, error: historyError }, { data: outcomes, error: outcomeError }] = await Promise.all([
      client.from('signal_state_history').select('*').eq('signal_id', request.params.id).order('occurred_at'),
      client.from('signal_outcome_evaluations').select('*').eq('signal_id', request.params.id).order('observed_candle_time'),
    ]);
    if (historyError || outcomeError) return reply.code(503).send({ error: 'Signal evaluation history is unavailable.' });
    return { signal, history: history ?? [], outcomes: outcomes ?? [] };
  });
}
