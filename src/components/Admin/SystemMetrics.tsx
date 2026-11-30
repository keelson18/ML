import { useCallback, useEffect, useState } from 'react';
import { Activity, Database, RefreshCw, Signal, Timer, Wifi } from 'lucide-react';
import { fetchAutonomyStatus, fetchMarketAvailability, type AutonomyStatus, type MarketAvailabilityRecord } from '../../lib/backend-api';

function Metric({ label, value, detail, icon: Icon }: { label: string; value: string | number; detail: string; icon: typeof Activity }) {
  return <article className="rounded-xl border border-border bg-bg/50 p-4"><div className="flex items-center gap-2 text-muted"><Icon className="h-4 w-4 text-primary" /><h3 className="text-sm font-medium">{label}</h3></div><p className="mt-3 text-2xl font-semibold tabular-nums">{value}</p><p className="mt-1 break-words text-xs text-muted">{detail}</p></article>;
}

export default function SystemMetrics() {
  const [status, setStatus] = useState<AutonomyStatus | null>(null);
  const [markets, setMarkets] = useState<MarketAvailabilityRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [nextStatus, nextMarkets] = await Promise.all([fetchAutonomyStatus(), fetchMarketAvailability(true)]);
      setStatus(nextStatus);
      setMarkets(nextMarkets);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Market intelligence metrics are unavailable.'); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void refresh(); }, 30_000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const verifiedTimeframes = markets.reduce((sum, market) => sum + (market.timeframes?.filter((item) => item.status === 'verified').length ?? 0), 0);
  const cards = [
    { label: 'Worker state', value: status?.state ?? 'Unavailable', detail: status?.lastError ?? 'No worker issue reported.', icon: Activity },
    { label: 'Verified markets', value: `${status?.verifiedMarkets ?? 0} / ${status?.registeredMarkets ?? 0}`, detail: 'Active adapter-supported markets with verified availability.', icon: Wifi },
    { label: 'Verified timeframes', value: verifiedTimeframes, detail: 'Market/timeframe checks with verified provider data.', icon: Timer },
    { label: 'Analyses persisted', value: status?.analysesPersisted ?? 0, detail: status?.lastAnalysisAt ? `Last analysis ${new Date(status.lastAnalysisAt).toLocaleString()}` : 'No analysis persisted yet.', icon: Database },
    { label: 'Signals published', value: status?.signalsPublished ?? 0, detail: 'Informational BUY/SELL findings; no orders or positions.', icon: Signal },
    { label: 'Outcomes evaluated', value: status?.outcomesEvaluated ?? 0, detail: `${status?.signalsCompleted ?? 0} signal observation horizons or invalidations completed.`, icon: Activity },
  ];

  return <section className="space-y-5" aria-busy={loading}>
    <header className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-base font-semibold">Market intelligence metrics</h2><p className="mt-1 text-sm text-muted">Measured analysis and provider coverage. No account balances, simulated returns, or execution totals are reported.</p></div><div className="flex items-center gap-3"><span className="text-xs text-muted">{status?.lastCycleAt ? `Updated ${new Date(status.lastCycleAt).toLocaleTimeString()}` : 'No cycle completed'}</span><button type="button" onClick={() => void refresh()} disabled={loading} aria-label="Refresh market intelligence metrics" className="min-h-11 min-w-11 rounded-lg border border-border hover:bg-bg disabled:opacity-50"><RefreshCw className={`mx-auto h-4 w-4 text-muted ${loading ? 'animate-spin' : ''}`} /></button></div></header>
    {error && <div role="alert" className="rounded-lg border border-danger/25 bg-danger/10 p-3 text-sm text-danger">Metrics could not be loaded: {error}</div>}
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{cards.map((card) => <Metric key={card.label} {...card} />)}</div>
    <p className="text-xs text-muted">Monitoring timeframes: {status?.monitoredTimeframes.join(', ') || 'Not configured'}{status?.lastError ? ` · Latest issue: ${status.lastError}` : ''}</p>
  </section>;
}
