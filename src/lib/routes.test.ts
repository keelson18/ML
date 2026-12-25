import { describe, expect, it } from 'vitest';
import { getInitialSidebarTab, pathForSidebarTab, sidebarTabFromPath } from './routes';

describe('authenticated workspace routing', () => {
  it('lands administrators in the separate admin workspace after sign-in', () => {
    expect(getInitialSidebarTab('/', 'admin')).toBe('admin');
    expect(getInitialSidebarTab('/login', 'admin')).toBe('admin');
  });

  it('preserves explicit user workspace deep links for administrators', () => {
    expect(getInitialSidebarTab('/markets', 'admin')).toBe('markets');
    expect(getInitialSidebarTab('/terminal', 'admin')).toBe('terminal');
  });

  it('does not initialize admin-only routes for ordinary users', () => {
    expect(getInitialSidebarTab('/admin', 'user')).toBe('dashboard');
    expect(getInitialSidebarTab('/ai-learning', 'user')).toBe('dashboard');
  });

  it('resolves the dedicated charts route for desktop and mobile navigation', () => {
    expect(sidebarTabFromPath('/charts')).toBe('charts');
    expect(pathForSidebarTab('charts')).toBe('/charts');
    expect(getInitialSidebarTab('/charts', 'user')).toBe('charts');
    expect(getInitialSidebarTab('/charts', 'admin')).toBe('charts');
  });
});
