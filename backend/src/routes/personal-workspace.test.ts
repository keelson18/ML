import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { personalWorkspaceRoutes } from './personal-workspace';

const { getSupabaseClientWithToken, getSupabaseClient } = vi.hoisted(() => ({
  getSupabaseClientWithToken: vi.fn(),
  getSupabaseClient: vi.fn(),
}));
vi.mock('../db', () => ({ getSupabaseClientWithToken, getSupabaseClient }));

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

afterEach(() => { getSupabaseClientWithToken.mockReset(); getSupabaseClient.mockReset(); });

describe('authenticated personal workspace routes', () => {
  it('rejects profile images whose bytes do not match the declared image type', async () => {
    const app = await createApp();
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/me/avatar',
      headers: { authorization: 'Bearer test-token' },
      payload: { contentType: 'image/png', data: Buffer.from('not a png').toString('base64') },
    });
    expect(response.statusCode).toBe(400);
    expect(getSupabaseClient).not.toHaveBeenCalled();
    await app.close();
  });

  it('stores a validated profile image under the authenticated user folder', async () => {
    const userId = '11111111-1111-4111-8111-111111111111';
    const upload = vi.fn().mockResolvedValue({ error: null });
    const remove = vi.fn().mockResolvedValue({ error: null });
    const maybeSingle = vi.fn().mockResolvedValue({ data: { id: userId }, error: null });
    const select = vi.fn(() => ({ maybeSingle }));
    const eq = vi.fn(() => ({ select }));
    const update = vi.fn(() => ({ eq }));
    getSupabaseClient.mockReturnValue({ storage: { from: vi.fn(() => ({ upload, remove })) } });
    getSupabaseClientWithToken.mockReturnValue({ from: vi.fn(() => ({ update })) });
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const app = await createApp();
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/me/avatar',
      headers: { authorization: 'Bearer test-token' },
      payload: { contentType: 'image/png', data: png.toString('base64') },
    });
    expect(response.statusCode).toBe(200);
    expect(upload).toHaveBeenCalledWith(`${userId}/profile.png`, png, expect.objectContaining({ contentType: 'image/png', upsert: true }));
    expect(update).toHaveBeenCalledWith({ avatar_url: `${userId}/profile.png` });
    await app.close();
  });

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

  it('filters personal preference and watchlist reads by the authenticated owner', async () => {
    const maybeSingle = vi.fn().mockResolvedValue({ data: null, error: null });
    const eq = vi.fn(() => ({ maybeSingle }));
    const select = vi.fn(() => ({ eq }));
    getSupabaseClientWithToken.mockReturnValue({ from: vi.fn(() => ({ select })) });
    const app = await createApp();
    const preferences = await app.inject({
      method: 'GET',
      url: '/api/v1/me/preferences',
      headers: { authorization: 'Bearer test-token' },
    });
    const watchlist = await app.inject({
      method: 'GET',
      url: '/api/v1/me/watchlist',
      headers: { authorization: 'Bearer test-token' },
    });
    expect(preferences.statusCode).toBe(200);
    expect(watchlist.statusCode).toBe(200);
    expect(eq).toHaveBeenNthCalledWith(1, 'user_id', '11111111-1111-4111-8111-111111111111');
    expect(eq).toHaveBeenNthCalledWith(2, 'user_id', '11111111-1111-4111-8111-111111111111');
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

  it('filters personal notification reads by the authenticated owner', async () => {
    const limit = vi.fn().mockResolvedValue({ data: [], error: null });
    const order = vi.fn(() => ({ limit }));
    const eq = vi.fn(() => ({ order }));
    const select = vi.fn(() => ({ eq }));
    getSupabaseClientWithToken.mockReturnValue({ from: vi.fn(() => ({ select })) });
    const app = await createApp();
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/me/notifications',
      headers: { authorization: 'Bearer test-token' },
    });
    expect(response.statusCode).toBe(200);
    expect(eq).toHaveBeenCalledWith('user_id', '11111111-1111-4111-8111-111111111111');
    await app.close();
  });

  it('filters notification read updates by both notification and owner IDs', async () => {
    const is = vi.fn().mockResolvedValue({ error: null });
    const ownerFilter = vi.fn(() => ({ is }));
    const idFilter = vi.fn(() => ({ eq: ownerFilter }));
    const update = vi.fn(() => ({ eq: idFilter }));
    getSupabaseClientWithToken.mockReturnValue({ from: vi.fn(() => ({ update })) });
    const app = await createApp();
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/me/notifications/22222222-2222-4222-8222-222222222222/read',
      headers: { authorization: 'Bearer test-token' },
    });
    expect(response.statusCode).toBe(200);
    expect(idFilter).toHaveBeenCalledWith('id', '22222222-2222-4222-8222-222222222222');
    expect(ownerFilter).toHaveBeenCalledWith('user_id', '11111111-1111-4111-8111-111111111111');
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
