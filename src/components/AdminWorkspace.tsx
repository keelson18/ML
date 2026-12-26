import { lazy, Suspense, useMemo, useState } from 'react';
import {
  Activity, ArrowLeft, BookOpen, Brain, CalendarDays, Database,
  FileText, Moon, Settings, ShieldCheck, Sun, Users,
} from 'lucide-react';
import AdminPanel, { type AdminTab } from './AdminPanel';

const AILearning = lazy(() => import('./pages/AILearning'));
type AdminWorkspaceTab = AdminTab | 'ai-learning';

interface Props {
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  onExitAdmin: () => void;
  onSignOut: () => void;
  initialTab?: AdminWorkspaceTab;
}

const ADMIN_NAV: { key: AdminWorkspaceTab; label: string; description: string; icon: typeof Activity }[] = [
  { key: 'health', label: 'System Overview', description: 'Operational health and service status across Quantum Intelligence.', icon: Activity },
  { key: 'metrics', label: 'System Metrics', description: 'Platform performance and operational measurements.', icon: Activity },
  { key: 'users', label: 'User Management', description: 'Review user accounts and administrative access.', icon: Users },
  { key: 'models', label: 'ML Models', description: 'Inspect model versions, artifacts and learning status.', icon: Brain },
  { key: 'ai-learning', label: 'AI Learning & Research', description: 'Review research evidence, experiments and learning records.', icon: Brain },
  { key: 'cms', label: 'Content Management', description: 'Manage platform content and published material.', icon: BookOpen },
  { key: 'logs', label: 'System Logs', description: 'Review operational and administrative audit events.', icon: FileText },
  { key: 'markets', label: 'Market Availability', description: 'Inspect provider checks and explicit market restrictions.', icon: Database },
  { key: 'events', label: 'Event Risk', description: 'Manage market event context and blackout windows.', icon: CalendarDays },
  { key: 'settings', label: 'Administration Settings', description: 'Review system autonomy and administrative controls.', icon: Settings },
];

export default function AdminWorkspace({ theme, onToggleTheme, onExitAdmin, onSignOut, initialTab = 'health' }: Props) {
  const [activeTab, setActiveTab] = useState<AdminWorkspaceTab>(initialTab);
  const activeSection = useMemo(() => ADMIN_NAV.find((item) => item.key === activeTab) ?? ADMIN_NAV[0], [activeTab]);

  const navigation = (compact = false) => (
    <nav aria-label="Administration navigation" className={compact ? 'flex min-w-max gap-2' : 'space-y-1'}>
      {ADMIN_NAV.map(({ key, label, icon: Icon }) => (
        <button
          key={key}
          type="button"
          onClick={() => setActiveTab(key)}
          aria-current={activeTab === key ? 'page' : undefined}
          className={activeTab === key
            ? 'flex items-center gap-3 rounded-lg bg-primary/10 px-3 py-2.5 text-left text-sm font-semibold text-primary'
            : 'flex items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm text-muted transition-colors hover:bg-surface hover:text-text'}
        >
          <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className={compact ? 'whitespace-nowrap' : 'truncate'}>{label}</span>
        </button>
      ))}
    </nav>
  );

  return (
    <div className="min-h-screen w-full bg-bg text-text">
      <header className="sticky top-0 z-30 flex min-h-16 items-center justify-between gap-3 border-b border-border bg-surface/95 px-4 backdrop-blur-md md:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <div className="h-9 w-9 shrink-0 overflow-hidden rounded-xl bg-white p-1"><img src="/logo.png" alt="" className="h-full w-full object-contain" /></div>
          <div className="min-w-0">
            <div className="truncate text-sm font-bold">Quantum Intelligence</div>
            <div className="text-[10px] font-semibold uppercase tracking-[0.18em] text-primary">Administration</div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button type="button" onClick={onToggleTheme} aria-label="Toggle theme" title="Toggle theme" className="rounded-lg p-2 text-muted hover:bg-bg hover:text-text">
            {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
          <button type="button" onClick={onExitAdmin} className="inline-flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-xs font-semibold hover:bg-bg">
            <ArrowLeft className="h-3.5 w-3.5" /><span className="hidden sm:inline">Trading workspace</span><span className="sm:hidden">Trading</span>
          </button>
          <button type="button" onClick={onSignOut} className="rounded-lg px-3 py-2 text-xs font-semibold text-muted hover:bg-bg hover:text-text">Sign out</button>
        </div>
      </header>

      <div className="mx-auto flex min-h-[calc(100vh-4rem)] max-w-[1440px]">
        <aside className="hidden w-64 shrink-0 border-r border-border bg-surface/40 p-4 md:flex md:flex-col">
          <div className="mb-5 rounded-xl border border-border bg-surface p-3">
            <div className="flex items-center gap-2 text-sm font-semibold"><ShieldCheck className="h-4 w-4 text-primary" /> Admin workspace</div>
            <p className="mt-1 text-xs leading-relaxed text-muted">Platform operations, access management and system oversight.</p>
          </div>
          {navigation()}
          <div className="mt-auto border-t border-border pt-4">
            <button type="button" onClick={onExitAdmin} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-medium text-muted hover:bg-surface hover:text-text">
              <ArrowLeft className="h-4 w-4" /> Return to trading workspace
            </button>
          </div>
        </aside>

        <main className="min-w-0 flex-1">
          <div className="border-b border-border px-4 py-5 md:px-8">
            <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-primary">Administration / {activeSection.label}</p>
            <h1 className="mt-1 text-xl font-bold tracking-tight md:text-2xl">{activeSection.label}</h1>
            <p className="mt-1 text-sm text-muted">{activeSection.description}</p>
          </div>
          <div className="overflow-x-auto border-b border-border bg-surface/40 px-3 py-2 md:hidden">
            {navigation(true)}
          </div>
          <div className="p-4 md:p-8">
            {activeTab === 'ai-learning' ? (
              <Suspense fallback={<div className="flex min-h-40 items-center justify-center text-sm text-muted" role="status">Loading AI research workspace…</div>}>
                <AILearning />
              </Suspense>
            ) : (
              <AdminPanel activeTab={activeTab} onActiveTabChange={(tab) => setActiveTab(tab)} navigationMode="external" />
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
