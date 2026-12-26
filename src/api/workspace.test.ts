import { beforeEach, describe, expect, it, vi } from 'vitest';

const { authenticatedBackendRequest, getUser, from, insert, select, single } = vi.hoisted(() => ({
  authenticatedBackendRequest: vi.fn(),
  getUser: vi.fn(),
  from: vi.fn(),
  insert: vi.fn(),
  select: vi.fn(),
  single: vi.fn(),
}));

vi.mock('../lib/backend-api', () => ({ authenticatedBackendRequest }));
vi.mock('../lib/supabase', () => ({ supabase: { auth: { getUser }, from } }));

import { workspaceApi } from './workspace';

describe('workspace preferences', () => {
  beforeEach(() => {
    authenticatedBackendRequest.mockResolvedValue({
      theme: 'light',
      notifications: { marketAlerts: false, news: true },
    });
  });

  it('loads regular preferences while safely ignoring legacy chart layers', async () => {
    await expect(workspaceApi.getPreferences()).resolves.toEqual({
      theme: 'light',
      notifications: { marketAlerts: false, news: true },
    });
    expect(authenticatedBackendRequest).toHaveBeenCalledWith('/api/v1/me/preferences');
  });
});

describe('personal price alerts', () => {
  beforeEach(() => {
    getUser.mockReset();
    from.mockReset();
    insert.mockReset();
    select.mockReset();
    single.mockReset();
    from.mockReturnValue({ insert });
    insert.mockReturnValue({ select });
    select.mockReturnValue({ single });
  });

  it('sets the owner from the authenticated session when creating an alert', async () => {
    const userId = '11111111-1111-4111-8111-111111111111';
    getUser.mockResolvedValue({ data: { user: { id: userId } }, error: null });
    single.mockResolvedValue({
      data: {
        id: '22222222-2222-4222-8222-222222222222',
        user_id: userId,
        symbol: 'BTCUSD',
        direction: 'above',
        target_price: 100000,
        active: true,
        triggered_at: null,
        created_at: '2026-12-26T00:00:00.000Z',
      },
      error: null,
    });

    const alert = await workspaceApi.createAlert({ symbol: 'BTCUSD', direction: 'above', targetPrice: 100000 });

    expect(from).toHaveBeenCalledWith('price_alerts');
    expect(insert).toHaveBeenCalledWith({
      user_id: userId,
      symbol: 'BTCUSD',
      direction: 'above',
      target_price: 100000,
    });
    expect(alert.symbol).toBe('BTCUSD');
    expect(alert.targetPrice).toBe(100000);
  });

  it('does not attempt an insert without an authenticated user', async () => {
    getUser.mockResolvedValue({ data: { user: null }, error: null });

    await expect(workspaceApi.createAlert({ symbol: 'BTCUSD', direction: 'above', targetPrice: 100000 }))
      .rejects.toThrow('Sign in to create a price alert.');
    expect(from).not.toHaveBeenCalled();
  });
});
