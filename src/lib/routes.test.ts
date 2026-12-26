import { describe, expect, it } from 'vitest';
import { getInitialSidebarTab, pathForSidebarTab, shouldOpenAdminWorkspaceOnInitialLoad, sidebarTabFromPath } from './routes';

describe('authenticated workspace routing', () => {
  it('lands administrators in the separate admin workspace after sign-in', () => {
    expect(getInitialSidebarTab('/', 'admin')).toBe('admin');
    expect(getInitialSidebarTab('/login', 'admin')).toBe('admin');
  });

  it('preserves explicit user workspace deep links for administrators', () => {
    expect(getInitialSidebarTab('/markets', 'admin')).toBe('markets');
    expect(getInitialSidebarTab('/terminal', 'admin')).toBe('terminal');
  });

  it('keeps AI Learning inside the separate admin workspace', () => {
    expect(getInitialSidebarTab('/ai-learning', 'admin')).toBe('ai-learning');
    expect(getInitialSidebarTab('/ai-learning', 'user')).toBe('dashboard');
  });

  it('does not initialize admin-only routes for ordinary users', () => {
    expect(getInitialSidebarTab('/admin', 'user')).toBe('dashboard');
    expect(getInitialSidebarTab('/ai-learning', 'user')).toBe('dashboard');
    expect(getInitialSidebarTab('/backtesting', 'user')).toBe('dashboard');
    expect(getInitialSidebarTab('/backtesting', 'admin')).toBe('backtesting');
  });

  it('resolves the dedicated charts route for desktop and mobile navigation', () => {
    expect(sidebarTabFromPath('/charts')).toBe('charts');
    expect(pathForSidebarTab('charts')).toBe('/charts');
    expect(getInitialSidebarTab('/charts', 'user')).toBe('charts');
    expect(getInitialSidebarTab('/charts', 'admin')).toBe('charts');
  });
});


describe('initial workspace handoff', () => {
  it('opens the admin control centre for an administrator arriving at the app root', () => {
    expect(shouldOpenAdminWorkspaceOnInitialLoad('/', 'admin')).toBe(true);
    expect(shouldOpenAdminWorkspaceOnInitialLoad('/login', 'admin')).toBe(true);
  });

  it('does not override explicit trading workspace links or ordinary users', () => {
    expect(shouldOpenAdminWorkspaceOnInitialLoad('/markets', 'admin')).toBe(false);
    expect(shouldOpenAdminWorkspaceOnInitialLoad('/terminal', 'admin')).toBe(false);
    expect(shouldOpenAdminWorkspaceOnInitialLoad('/', 'user')).toBe(false);
    expect(shouldOpenAdminWorkspaceOnInitialLoad('/', null)).toBe(false);
  });
});
