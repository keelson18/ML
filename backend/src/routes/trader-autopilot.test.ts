import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { traderRoutes } from './trader';

const mocks = vi.hoisted(() => {
  const maybeSingle = vi.fn();
  const eq = vi.fn(() => ({ maybeSingle }));
  const select = vi.fn(() => ({ eq }));
  const from = vi.fn(() => ({ select }));
  return {
    maybeSingle, eq, select, from,
    userRpc: vi.fn(),
    serviceRpc: vi.fn(),
    schedulerDiagnostics: vi.fn(),
  };
});

vi.mock('../db', () => ({
  getSupabaseClientWithToken: vi.fn(() => ({ from: mocks.from, rpc: mocks.userRpc })),
  getSupabaseClient: vi.fn(() => ({ rpc: mocks.serviceRpc })),
}));

vi.mock('../config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../config')>();
  return { ...actual, config: { ...actual.config, autonomousTradingEnabled: true } };
});

vi.mock('../services/marketAvailability', () => ({
  ensureMarketReadiness: vi.fn().mockResolvedValue(undefined),
  getMarketAvailability: vi.fn(() => []),
  getMarketReadiness: vi.fn(() => ({ state: 'Ready', reason: null, checkedAt: Date.now() })),
}));

vi.mock('../services/marketRestrictions', () => ({
  getBlockedMarketSymbols: vi.fn().mockResolvedValue(new Set<string>()),
}));

vi.mock('../autonomy/paper-autopilot', () => ({
  paperAutopilotScheduler: { diagnostics: mocks.schedulerDiagnostics },
  configuredAutopilotSymbols: vi.fn((symbols: string[]) => symbols),
  isAutopilotSymbol: vi.fn(() => true),
}));

async function createApp() {
  const app = Fastify();
  app.decorateRequest('authenticatedUserId', null);
  app.decorateRequest('accessToken', null);
  app.decorate('requireAuth', async (request: FastifyRequest, reply: FastifyReply) => {
    const token = request.headers.authorization?.slice('Bearer '.length);
    if (!token) { reply.code(401).send({ error: 'Authentication required.' }); return; }
    request.authenticatedUserId = token;
    request.accessToken = token;
  });
  app.decorate('requireAdmin', app.requireAuth);
  await app.register(traderRoutes);
  await app.ready();
  return app;
}

describe('paper autopilot resume authorization', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.maybeSingle.mockResolvedValue({ data: { enabled: true, symbols: ['BTCUSD'] }, error: null });
    mocks.serviceRpc.mockResolvedValue({ data: null, error: null });
    mocks.userRpc.mockResolvedValue({ data: { maxSymbolsPerUser: 3 }, error: null });
    mocks.schedulerDiagnostics.mockReturnValue({
      lastCycleAt: '2026-12-26T00:00:00.000Z', lastError: 'internal provider credential error',
      activeLeaseCount: 4, leaseContentionCount: 9, gateBlockedCounts: { data: 12 },
      lastGateBlocks: {
        'user-123:provider-unavailable': { accountId: 'user-123', reason: 'This account provider is unavailable.', cycleAt: '2026-12-26T00:00:00.000Z' },
        'user-456:provider-unavailable': { accountId: 'user-456', reason: 'Another account provider is unavailable.', cycleAt: '2026-12-26T00:00:00.000Z' },
      },
    });
  });

  it('returns only this account’s gate blocks, not global scheduler diagnostics', async () => {
    const app = await createApp();
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/trader/autopilot',
      headers: { authorization: 'Bearer user-123' },
    });

    expect(response.statusCode).toBe(200);
    const diagnostics = response.json().diagnostics;
    expect(diagnostics).toEqual({
      lastGateBlocks: {
        'provider-unavailable': { reason: 'This account provider is unavailable.', cycleAt: '2026-12-26T00:00:00.000Z' },
      },
    });
    expect(JSON.stringify(diagnostics)).not.toContain('internal provider credential error');
    expect(JSON.stringify(diagnostics)).not.toContain('user-456');
    await app.close();
  });

  it('uses the server-only resume RPC after checking the caller owns an enabled enrollment', async () => {
    const app = await createApp();
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/trader/autopilot/resume',
      headers: { authorization: 'Bearer user-123' },
      payload: {},
    });

    expect(response.statusCode).toBe(200);
    expect(mocks.from).toHaveBeenCalledWith('paper_autopilot');
    expect(mocks.eq).toHaveBeenCalledWith('account_id', 'user-123');
    expect(mocks.serviceRpc).toHaveBeenCalledWith('resume_paper_autopilot', { p_account_id: 'user-123' });
    expect(mocks.userRpc).not.toHaveBeenCalled();
    await app.close();
  });

  it('does not invoke the service-only RPC when the caller has no enabled enrollment', async () => {
    mocks.maybeSingle.mockResolvedValueOnce({ data: { enabled: false, symbols: ['BTCUSD'] }, error: null });
    const app = await createApp();
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/trader/autopilot/resume',
      headers: { authorization: 'Bearer user-123' },
      payload: {},
    });

    expect(response.statusCode).toBe(409);
    expect(mocks.serviceRpc).not.toHaveBeenCalled();
    await app.close();
  });
});
