import { beforeEach, describe, expect, it, vi } from 'vitest';

const { authenticatedBackendRequest } = vi.hoisted(() => ({
  authenticatedBackendRequest: vi.fn(),
}));

vi.mock('../lib/backend-api', () => ({ authenticatedBackendRequest }));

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
