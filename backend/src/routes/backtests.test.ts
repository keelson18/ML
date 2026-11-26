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
  await app.register(backtestRoutes);
  await app.ready();
  return app;
}

describe('backtest run owner reads', () => {
  afterEach(() => { fixture.runsByToken.clear(); });

  // A run visible to one bearer session must not appear in another session's list or detail response.
  it('uses caller-scoped reads and does not expose another user’s run', async () => {
    const ownerRun = { id: '00000000-0000-4000-8000-000000000001', status: 'completed' };
    fixture.runsByToken.set('owner-token', [ownerRun]);
    const app = await createApp();

    const ownerList = await app.inject({ url: '/api/v1/backtests', headers: { authorization: 'Bearer owner-token' } });
    const otherList = await app.inject({ url: '/api/v1/backtests', headers: { authorization: 'Bearer other-token' } });
    const otherDetail = await app.inject({ url: `/api/v1/backtests/${ownerRun.id}`, headers: { authorization: 'Bearer other-token' } });

    expect(ownerList.statusCode).toBe(200);
    expect(ownerList.json().runs).toEqual([ownerRun]);
    expect(otherList.statusCode).toBe(200);
    expect(otherList.json().runs).toEqual([]);
    expect(otherDetail.statusCode).toBe(404);
    await app.close();
  });
});
