import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { getSupabaseClientWithToken } from '../db';

const querySchema = z.object({
  status: z.enum(['detected', 'confirmed', 'active', 'invalidated', 'expired', 'outcome_recorded']).optional(),
  symbol: z.string().regex(/^[A-Z0-9._-]{1,20}$/).optional(),
  timeframe: z.enum(['1m', '3m', '5m', '15m', '30m', '1h', '4h', '1d', '1w', '1M']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
}).strict();
const idSchema = z.string().uuid();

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
