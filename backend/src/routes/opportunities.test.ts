import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { opportunityRoutes } from './opportunities';

const dbState = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>>,
  error: null as { code: string; message: string } | null,
  calls: [] as Array<{ method: string; args: unknown[] }>,
}));

vi.mock('../db', () => ({
  getSupabaseClientWithToken: () => ({
    from: (table: string) => {
      dbState.calls.push({ method: 'from', args: [table] });
      const builder = {
        select(columns: string) { dbState.calls.push({ method: 'select', args: [columns] }); return this; },
        not(...args: unknown[]) { dbState.calls.push({ method: 'not', args }); return this; },
        gte(...args: unknown[]) { dbState.calls.push({ method: 'gte', args }); return this; },
        order(...args: unknown[]) { dbState.calls.push({ method: 'order', args }); return this; },
        limit(...args: unknown[]) { dbState.calls.push({ method: 'limit', args }); return this; },
        eq(...args: unknown[]) { dbState.calls.push({ method: 'eq', args }); return this; },
        then(resolve: (value: { data: Array<Record<string, unknown>>; error: typeof dbState.error }) => unknown, reject: (reason: unknown) => unknown) {
          return Promise.resolve({ data: dbState.rows, error: dbState.error }).then(resolve, reject);
        },
      };
      return builder;
    },
  }),
}));

async function createApp() {
  const app = Fastify();
  app.decorateRequest('authenticatedUserId', null);
  app.decorateRequest('accessToken', null);
  app.decorate('requireAuth', async (request: FastifyRequest, reply: FastifyReply) => {
    const token = request.headers.authorization?.slice('Bearer '.length);
    if (!token) return reply.code(401).send({ error: 'Authentication required.' });
    request.authenticatedUserId = token;
    request.accessToken = token;
  });
  await app.register(opportunityRoutes);
  await app.ready();
  return app;
}

function opportunity(status: 'WATCHING' | 'TRIGGERED' = 'WATCHING') {
  return {
    direction: 'BUY', status, entryZone: { low: 100, high: 101 }, entry: 101,
    trigger: { kind: 'close_above_level', level: 102 }, triggerConfirmed: status === 'TRIGGERED',
    thesisInvalidation: 98, protectiveStop: 97.5, targets: [{ price: 109 }],
    grossRiskReward: 2, blockers: status === 'WATCHING' ? ['Wait for trigger.'] : [],
  };
}

function row(id: string, candleTime: string, state: 'WATCHING' | 'TRIGGERED' = 'WATCHING') {
  return {
    id, symbol: 'EURUSD', asset_class: 'forex', timeframe: '15m', candle_time: candleTime,
    provider: 'fixture-provider', dataset_id: 'fixture-dataset',
    decision: { decision: 'NO_TRADE', confidence: 0.72, strategy: 'Trend pullback', explanation: 'Waiting for entry confirmation.', opportunity: opportunity(state) },
  };
}

describe('market-wide opportunity feed', () => {
  let app: Awaited<ReturnType<typeof createApp>> | undefined;
  afterEach(async () => {
    await app?.close();
    app = undefined;
    dbState.rows = [];
    dbState.error = null;
    dbState.calls = [];
  });

  it('requires authentication', async () => {
    app = await createApp();
    expect((await app.inject('/api/v1/opportunities')).statusCode).toBe(401);
    expect(dbState.calls).toEqual([]);
  });

  it('rejects invalid filters before database access', async () => {
    app = await createApp();
    const headers = { authorization: 'Bearer test-user' };
    expect((await app.inject({ url: '/api/v1/opportunities?symbol=eur/usd', headers })).statusCode).toBe(400);
    expect((await app.inject({ url: '/api/v1/opportunities?status=BUY', headers })).statusCode).toBe(400);
    expect((await app.inject({ url: '/api/v1/opportunities?limit=101', headers })).statusCode).toBe(400);
    expect(dbState.calls).toEqual([]);
  });

  it('returns only valid, unexpired opportunities and keeps them separate from actionable signals', async () => {
    const now = Math.floor(Date.now() / 1000);
    dbState.rows = [
      row('fresh-watch', new Date((now - 60) * 1000).toISOString(), 'WATCHING'),
      { ...row('fresh-trigger', new Date((now - 120) * 1000).toISOString(), 'TRIGGERED'), symbol: 'BTCUSD', asset_class: 'crypto', timeframe: '1h' },
      row('older-opposite-candidate', new Date((now - 300) * 1000).toISOString(), 'WATCHING'),
      row('expired', new Date((now - 10 * 60 * 60) * 1000).toISOString(), 'WATCHING'),
      { ...row('malformed', new Date((now - 60) * 1000).toISOString()), decision: { opportunity: { direction: 'BUY' } } },
    ];
    app = await createApp();
    const response = await app.inject({ url: '/api/v1/opportunities?limit=10', headers: { authorization: 'Bearer test-user' } });
    expect(response.statusCode).toBe(200);
    const payload = response.json();
    expect(payload.opportunities.map((item: { id: string }) => item.id)).toEqual(['fresh-watch', 'fresh-trigger']);
    expect(payload.opportunities[0].decision.action).toBe('NO_TRADE');
    expect(payload.opportunities[0].opportunity.status).toBe('WATCHING');
    expect(payload.opportunities[1].opportunity.status).toBe('TRIGGERED');
    expect(dbState.calls.some((call) => call.method === 'from' && call.args[0] === 'market_analysis_runs')).toBe(true);
    expect(dbState.calls.some((call) => call.method === 'not' && call.args[0] === 'decision->opportunity')).toBe(true);
  });

  it('supports symbol, timeframe, asset class and status filters', async () => {
    dbState.rows = [row('fresh', new Date(Date.now() - 60_000).toISOString(), 'TRIGGERED')];
    app = await createApp();
    const response = await app.inject({
      url: '/api/v1/opportunities?symbol=EURUSD&timeframe=15m&assetClass=forex&status=TRIGGERED',
      headers: { authorization: 'Bearer test-user' },
    });
    expect(response.statusCode).toBe(200);
    expect(dbState.calls.filter((call) => call.method === 'eq').map((call) => call.args)).toEqual([
      ['symbol', 'EURUSD'], ['timeframe', '15m'], ['asset_class', 'forex'],
    ]);
    expect(response.json().opportunities).toHaveLength(1);
  });

  it('does not resurrect an older WATCHING setup when the latest setup is TRIGGERED', async () => {
    const now = Date.now();
    dbState.rows = [
      row('latest-triggered', new Date(now - 60_000).toISOString(), 'TRIGGERED'),
      row('older-watching', new Date(now - 120_000).toISOString(), 'WATCHING'),
    ];
    app = await createApp();
    const response = await app.inject({
      url: '/api/v1/opportunities?status=WATCHING',
      headers: { authorization: 'Bearer test-user' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().opportunities).toEqual([]);
  });

  it('fails closed when persisted analysis cannot be read', async () => {
    dbState.error = { code: 'PGRST000', message: 'database unavailable' };
    app = await createApp();
    const response = await app.inject({ url: '/api/v1/opportunities', headers: { authorization: 'Bearer test-user' } });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ error: 'Market opportunities are unavailable. Verify the intelligence database migration.' });
  });
});
