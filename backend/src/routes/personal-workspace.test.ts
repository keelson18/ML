import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { personalWorkspaceRoutes } from './personal-workspace';

const { getSupabaseClientWithToken } = vi.hoisted(() => ({
  getSupabaseClientWithToken: vi.fn(),
}));
vi.mock('../db', () => ({ getSupabaseClientWithToken }));

async function createApp() {
  const app = Fastify();
  app.decorateRequest('authenticatedUserId', null);
  app.decorateRequest('accessToken', null);
  app.decorate('requireAuth', async (request: FastifyRequest, reply: FastifyReply) => {
    const token = request.headers.authorization?.slice('Bearer '.length);
    if (!token) return reply.code(401).send({ error: 'Authentication required.' });
    request.authenticatedUserId = '11111111-1111-4111-8111-111111111111';
    request.accessToken = token;
  });
  await app.register(personalWorkspaceRoutes);
  await app.ready();
  return app;
}

afterEach(() => getSupabaseClientWithToken.mockReset());

describe('authenticated personal workspace routes', () => {
  it('rejects anonymous watchlist and preference requests', async () => {
    const app = await createApp();
    expect((await app.inject('/api/v1/me/watchlist')).statusCode).toBe(401);
    expect((await app.inject('/api/v1/me/preferences')).statusCode).toBe(401);
    await app.close();
  });

  it('rejects unsupported watchlist symbols', async () => {
    const app = await createApp();
    const response = await app.inject({
      method: 'PUT',
      url: '/api/v1/me/watchlist',
      headers: { authorization: 'Bearer test-token' },
      payload: { symbols: ['BTCUSDT'] },
    });
    expect(response.statusCode).toBe(400);
    await app.close();
  });

  it('saves a deduplicated validated watchlist', async () => {
    const upsert = vi.fn().mockResolvedValue({ error: null });
    getSupabaseClientWithToken.mockReturnValue({ from: vi.fn((table: string) => table === 'user_watchlists'
      ? { upsert }
      : { maybeSingle: vi.fn() }) });
    const app = await createApp();
    const response = await app.inject({
      method: 'PUT',
      url: '/api/v1/me/watchlist',
      headers: { authorization: 'Bearer test-token' },
      payload: { symbols: ['BTCUSD', 'BTCUSD', 'EURUSD'] },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().symbols).toEqual(['BTCUSD', 'EURUSD']);
    await app.close();
  });

  it('updates only supplied preference fields without reading and rewriting the whole row', async () => {
    const single = vi.fn().mockResolvedValue({
      data: { theme: 'dark', notifications: { marketAlerts: false, news: true } },
      error: null,
    });
    const select = vi.fn(() => ({ single }));
    const upsert = vi.fn(() => ({ select }));
    getSupabaseClientWithToken.mockReturnValue({ from: vi.fn(() => ({ upsert })) });
    const app = await createApp();
    const response = await app.inject({
      method: 'PUT',
      url: '/api/v1/me/preferences',
      headers: { authorization: 'Bearer test-token' },
      payload: { notifications: { marketAlerts: false, news: true } },
    });
    expect(response.statusCode).toBe(200);
    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({
      user_id: '11111111-1111-4111-8111-111111111111',
      notifications: { marketAlerts: false, news: true },
    }), { onConflict: 'user_id' });
    expect(upsert.mock.calls[0][0]).not.toHaveProperty('theme');
    expect(response.json().notifications).toEqual({ marketAlerts: false, news: true });
    await app.close();
  });

  it('validates notification preferences', async () => {
    const app = await createApp();
    const response = await app.inject({
      method: 'PUT',
      url: '/api/v1/me/preferences',
      headers: { authorization: 'Bearer test-token' },
      payload: { notifications: { marketAlerts: 'yes', news: false } },
    });
    expect(response.statusCode).toBe(400);
    await app.close();
  });

  it('rejects malformed notification identifiers', async () => {
    const app = await createApp();
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/me/notifications/not-a-uuid/read',
      headers: { authorization: 'Bearer test-token' },
    });
    expect(response.statusCode).toBe(400);
    await app.close();
  });
});
