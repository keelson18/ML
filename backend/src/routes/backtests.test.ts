// Backtest reads must stay on the caller's bearer-scoped database client so RLS can enforce ownership.
import { afterEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { backtestRoutes } from './backtests';

const fixture = vi.hoisted(() => ({
  runsByToken: new Map<string, Array<Record<string, unknown>>>(),
}));

vi.mock('../db', () => ({
  getSupabaseClient: vi.fn(),
  // Model the owner-filtered rows returned by the database RLS policy for each JWT.
  getSupabaseClientWithToken: vi.fn((token: string) => ({
    from: () => ({
      select: () => ({
        order: () => ({ limit: async () => ({ data: fixture.runsByToken.get(token) ?? [], error: null }) }),
        eq: (_column: string, id: string) => ({
          maybeSingle: async () => ({ data: (fixture.runsByToken.get(token) ?? []).find((run) => run.id === id) ?? null, error: null }),
        }),
      }),
    }),
  })),
}));

async function createApp() {
  const app = Fastify();
  app.decorateRequest('accessToken', null);
  app.decorateRequest('authenticatedUserId', null);
  app.decorate('requireAuth', async (request: FastifyRequest, reply: FastifyReply) => {
    const token = request.headers.authorization?.replace(/^Bearer /, '');
    if (!token) return reply.code(401).send({ error: 'Authentication required.' });
    request.accessToken = token;
    request.authenticatedUserId = token.replace('-token', '');
  });
  app.decorate('requireAdmin', async (request: FastifyRequest, reply: FastifyReply) => {
    await app.requireAuth(request, reply);
    if (reply.sent) return;
    if (!request.accessToken?.endsWith('admin-token')) return reply.code(403).send({ error: 'Admin access required' });
  });
  await app.register(backtestRoutes);
  await app.ready();
  return app;
}

describe('backtest admin access and owner reads', () => {
  afterEach(() => { fixture.runsByToken.clear(); });

  // A run visible to one bearer session must not appear in another session's list or detail response.
  it('uses caller-scoped reads and does not expose another user’s run', async () => {
    const ownerRun = { id: '00000000-0000-4000-8000-000000000001', status: 'completed' };
    fixture.runsByToken.set('admin-token', [ownerRun]);
    fixture.runsByToken.set('other-admin-token', []);
    const app = await createApp();

    const ownerList = await app.inject({ url: '/api/v1/backtests', headers: { authorization: 'Bearer admin-token' } });
    const otherList = await app.inject({ url: '/api/v1/backtests', headers: { authorization: 'Bearer other-admin-token' } });
    const otherDetail = await app.inject({ url: `/api/v1/backtests/${ownerRun.id}`, headers: { authorization: 'Bearer other-admin-token' } });

    expect(ownerList.statusCode).toBe(200);
    expect(ownerList.json().runs).toEqual([ownerRun]);
    expect(otherList.statusCode).toBe(200);
    expect(otherList.json().runs).toEqual([]);
    expect(otherDetail.statusCode).toBe(404);
    await app.close();
  });

  it('rejects authenticated non-admins from backtest endpoints', async () => {
    const app = await createApp();
    const response = await app.inject({ url: '/api/v1/backtests', headers: { authorization: 'Bearer user-token' } });
    expect(response.statusCode).toBe(403);
    await app.close();
  });
});
