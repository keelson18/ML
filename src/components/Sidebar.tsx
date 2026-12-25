import { Activity, BarChart3, Shield, Settings, TrendingUp, Brain, Zap, History, Star, Newspaper } from 'lucide-react';
import type { SidebarTab } from '../lib/routes';
import { Button } from './ui';
export type { SidebarTab } from '../lib/routes';

interface Props {
  activeTab: SidebarTab;
  onTabChange: (tab: SidebarTab) => void;
  isAdmin: boolean;
}

const NAV_ITEMS: { key: SidebarTab; label: string; icon: typeof Activity; adminOnly?: boolean }[] = [
  { key: 'dashboard', label: 'Dashboard', icon: Activity },
  { key: 'markets', label: 'Markets', icon: BarChart3 },
  { key: 'charts', label: 'Charts', icon: TrendingUp },
  { key: 'terminal', label: 'Trading Terminal', icon: TrendingUp },
  { key: 'ai-analysis', label: 'Signal Intelligence', icon: Brain },
  { key: 'strategies', label: 'Strategies', icon: Zap },
  { key: 'backtesting', label: 'Backtesting', icon: History },
  { key: 'watchlists', label: 'Watchlists', icon: Star },
  { key: 'news', label: 'News', icon: Newspaper },
  { key: 'ai-learning', label: 'AI Learning', icon: Brain, adminOnly: true },
  { key: 'settings', label: 'Settings', icon: Settings },
];

const NAV_GROUPS = [
  { label: 'Operate', keys: ['dashboard', 'markets', 'charts', 'terminal', 'watchlists'] as SidebarTab[] },
  { label: 'Research', keys: ['ai-analysis', 'strategies', 'backtesting', 'news', 'ai-learning'] as SidebarTab[] },
  { label: 'Account', keys: ['settings'] as SidebarTab[] },
];

export default function Sidebar({ activeTab, onTabChange, isAdmin }: Props) {
  return (
    <aside id="app-navigation" className="app-sidebar">
      <div className="sidebar-brand">
        <div className="flex items-center gap-2 min-w-0"><div className="sidebar-mark"><Activity className="w-3.5 h-3.5 text-primary" /></div><span className="sidebar-wordmark">Quantum <small>INTELLIGENCE</small></span></div>
        <p className="mt-2 pl-1 text-[10px] font-semibold uppercase tracking-[0.16em] text-muted">Trading workspace</p>
      </div>

      <nav className="sidebar-nav" aria-label="Trading workspace navigation">
        {NAV_GROUPS.map((group) => <div className="sidebar-group" key={group.label}>
          <div className="sidebar-group-label">{group.label}</div>
          {NAV_ITEMS.filter((item) => group.keys.includes(item.key) && (!item.adminOnly || isAdmin)).map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.key;
            return <Button key={item.key} variant="ghost" size="sm" onClick={() => onTabChange(item.key)} className={isActive ? 'sidebar-link is-active justify-start text-left' : 'sidebar-link justify-start text-left'} aria-current={isActive ? 'page' : undefined}>
              <Icon className="sidebar-link-icon" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate text-left">{item.label}</span>
            </Button>;
          })}
        </div>)}
      </nav>

      {isAdmin && <div className="border-t border-border px-3 py-3">
        <p className="mb-2 px-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-muted">Workspaces</p>
        <Button variant="ghost" size="sm" onClick={() => onTabChange('admin')} className="sidebar-link w-full justify-start text-left">
          <Shield className="sidebar-link-icon" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate text-left">Admin Control Centre</span>
        </Button>
      </div>}
    </aside>
  );
}
