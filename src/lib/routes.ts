export type SidebarTab = 'dashboard' | 'markets' | 'charts' | 'terminal' | 'ai-analysis' | 'strategies' | 'backtesting' | 'watchlists' | 'news' | 'ai-learning' | 'admin' | 'settings';

export const SIDEBAR_PATHS: Record<SidebarTab, string> = {
  dashboard: '/',
  markets: '/markets',
  charts: '/charts',
  terminal: '/terminal',
  'ai-analysis': '/signals',
  strategies: '/strategies',
  backtesting: '/backtesting',
  watchlists: '/watchlists',
  news: '/news',
  'ai-learning': '/ai-learning',
  admin: '/admin',
  settings: '/settings',
};

export function sidebarTabFromPath(pathname: string): SidebarTab {
  const match = (Object.entries(SIDEBAR_PATHS) as [SidebarTab, string][]).find(([, path]) => path === pathname);
  return match?.[0] ?? 'dashboard';
}

export function pathForSidebarTab(tab: SidebarTab): string {
  return SIDEBAR_PATHS[tab];
}

/**
 * Resolve the first authenticated workspace. Administrators land in the separate
 * control centre after sign-in, while direct links to ordinary user pages remain usable.
 * Non-admin users cannot initialize an admin-only route.
 */
export function getInitialSidebarTab(pathname: string, role?: string | null): SidebarTab {
  const requested = sidebarTabFromPath(pathname);
  if ((requested === 'admin' || requested === 'ai-learning' || requested === 'backtesting') && role !== 'admin') return 'dashboard';
  if (role === 'admin' && (pathname === '/' || pathname === '/login')) return 'admin';
  return requested;
}


/**
 * Only apply this once after authentication has restored the user's profile.
 * An administrator's first visit to the app opens the control centre; choosing
 * "Trading workspace" later is an intentional navigation and must be preserved.
 */
export function shouldOpenAdminWorkspaceOnInitialLoad(pathname: string, role?: string | null): boolean {
  return role === 'admin' && (pathname === '/' || pathname === '/login');
}
