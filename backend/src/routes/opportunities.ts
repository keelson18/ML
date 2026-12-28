import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { getSupabaseClientWithToken } from '../db';
import { candleSeconds } from '../trader/candle-math';

const timeframes = ['1m', '3m', '5m', '15m', '30m', '1h', '4h', '1d', '1w', '1M'] as const;
const querySchema = z.object({
  symbol: z.string().regex(/^[A-Z0-9._-]{1,20}$/).optional(),
  timeframe: z.enum(timeframes).optional(),
  assetClass: z.enum(['crypto', 'commodity', 'forex', 'index', 'stock']).optional(),
  status: z.enum(['WATCHING', 'TRIGGERED']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
}).strict();

interface OpportunityPayload {
  direction: 'BUY' | 'SELL';
  status: 'WATCHING' | 'TRIGGERED';
  entryZone: { low: number; high: number };
  entry: number;
  trigger: { kind: string; level: number };
  triggerConfirmed: boolean;
  thesisInvalidation: number;
  protectiveStop: number;
  targets: Array<{ price: number }>;
  grossRiskReward: number;
  netRiskReward?: number;
  blockers: string[];
}

function isOpportunity(value: unknown): value is OpportunityPayload {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  const zone = item.entryZone as Record<string, unknown> | null;
  const trigger = item.trigger as Record<string, unknown> | null;
  const targets = item.targets;
  return (item.direction === 'BUY' || item.direction === 'SELL')
    && (item.status === 'WATCHING' || item.status === 'TRIGGERED')
    && Boolean(zone) && typeof zone?.low === 'number' && Number.isFinite(zone.low)
    && typeof zone?.high === 'number' && Number.isFinite(zone.high)
    && zone.low > 0 && zone.high >= zone.low
    && typeof item.entry === 'number' && Number.isFinite(item.entry) && item.entry > 0
    && Boolean(trigger) && typeof trigger?.kind === 'string' && typeof trigger?.level === 'number' && Number.isFinite(trigger.level)
    && typeof item.triggerConfirmed === 'boolean'
    && typeof item.thesisInvalidation === 'number' && Number.isFinite(item.thesisInvalidation) && item.thesisInvalidation > 0
    && typeof item.protectiveStop === 'number' && Number.isFinite(item.protectiveStop) && item.protectiveStop > 0
    && Array.isArray(targets) && targets.length > 0
    && targets.every((target) => target && Number.isFinite(target.price) && target.price > 0)
    && typeof item.grossRiskReward === 'number' && Number.isFinite(item.grossRiskReward)
    && Array.isArray(item.blockers) && item.blockers.every((blocker) => typeof blocker === 'string');
}

export async function opportunityRoutes(app: FastifyInstance) {
  app.get('/api/v1/opportunities', { preHandler: app.requireAuth }, async (request, reply) => {
    if (!request.accessToken) return reply.code(401).send({ error: 'Authentication required.' });
    const parsed = querySchema.safeParse(request.query);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid opportunity query.' });
    const filters = parsed.data;
    const client = getSupabaseClientWithToken(request.accessToken);
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();

    let query = client.from('market_analysis_runs')
      .select('id,symbol,asset_class,timeframe,candle_time,provider,dataset_id,decision')
      .not('decision->opportunity', 'is', null)
      .gte('candle_time', since)
      .order('candle_time', { ascending: false })
      .limit(1000);
    if (filters.symbol) query = query.eq('symbol', filters.symbol);
    if (filters.timeframe) query = query.eq('timeframe', filters.timeframe);
    if (filters.assetClass) query = query.eq('asset_class', filters.assetClass);

    const { data, error } = await query;
    if (error) {
      request.log.error({ code: error.code }, 'persisted market opportunities could not be read');
      return reply.code(503).send({ error: 'Market opportunities are unavailable. Verify the intelligence database migration.' });
    }

    const nowSeconds = Math.floor(Date.now() / 1000);
    const seenMarkets = new Set<string>();
    const opportunities = (data ?? []).flatMap((row) => {
      const decision = row.decision as Record<string, unknown> | null;
      const opportunity = decision?.opportunity;
      if (!isOpportunity(opportunity)) return [];
      const candleSecondsValue = Math.floor(new Date(String(row.candle_time)).getTime() / 1000);
      if (!Number.isFinite(candleSecondsValue)) return [];
      const expiresAtSeconds = candleSecondsValue + candleSeconds(row.timeframe, candleSecondsValue) * 24;
      if (expiresAtSeconds <= nowSeconds) return [];
      // Keep only the newest candidate for each instrument/timeframe. Older opposite-side
      // candidates must not appear beside a newer setup for the same chart.
      const marketKey = `${row.symbol}:${row.timeframe}`;
      if (seenMarkets.has(marketKey)) return [];
      seenMarkets.add(marketKey);
      if (filters.status && opportunity.status !== filters.status) return [];
      return [{
        id: String(row.id),
        symbol: String(row.symbol),
        assetClass: String(row.asset_class),
        timeframe: row.timeframe,
        candleTime: String(row.candle_time),
        expiresAt: new Date(expiresAtSeconds * 1000).toISOString(),
        provider: String(row.provider),
        datasetId: String(row.dataset_id),
        decision: {
          action: typeof decision?.decision === 'string' ? decision.decision : 'NO_TRADE',
          confidence: typeof decision?.confidence === 'number' && Number.isFinite(decision.confidence) ? decision.confidence : 0,
          strategy: typeof decision?.strategy === 'string' ? decision.strategy : 'Market structure',
          explanation: typeof decision?.explanation === 'string' ? decision.explanation : '',
        },
        opportunity,
      }];
    }).slice(0, filters.limit);

    return { opportunities, count: opportunities.length, asOf: new Date().toISOString() };
  });
}
