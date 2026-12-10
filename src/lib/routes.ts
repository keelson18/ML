export type SidebarTab = 'dashboard' | 'markets' | 'terminal' | 'ai-analysis' | 'strategies' | 'backtesting' | 'watchlists' | 'news' | 'ai-learning' | 'admin' | 'settings';

export const SIDEBAR_PATHS: Record<SidebarTab, string> = {
  dashboard: '/',
  markets: '/markets',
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
