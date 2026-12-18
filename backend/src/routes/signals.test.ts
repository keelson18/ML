import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { signalRoutes } from './signals';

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
  await app.register(signalRoutes);
  await app.ready();
  return app;
}

describe('persisted signal API access and validation', () => {
  let app: Awaited<ReturnType<typeof createApp>> | undefined;
  afterEach(async () => { await app?.close(); app = undefined; });

  it('requires authentication for list and detail reads', async () => {
    app = await createApp();
    expect((await app.inject('/api/v1/signals')).statusCode).toBe(401);
    expect((await app.inject('/api/v1/signals/not-a-uuid')).statusCode).toBe(401);
  });

  it('rejects invalid filters and identifiers before database access', async () => {
    app = await createApp();
    const headers = { authorization: 'Bearer test-user' };
    expect((await app.inject({ url: '/api/v1/signals?limit=1000', headers })).statusCode).toBe(400);
    expect((await app.inject({ url: '/api/v1/signals?symbol=btc/usd', headers })).statusCode).toBe(400);
    expect((await app.inject({ url: '/api/v1/signals/not-a-uuid', headers })).statusCode).toBe(400);
    expect((await app.inject({ url: '/api/v1/signals/performance/summary?limit=1001', headers })).statusCode).toBe(400);
  });
});
