import { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { fetchAutonomyStatus, fetchMarketAvailability, type AutonomyStatus, type MarketAvailabilityRecord } from '../../lib/backend-api';

const statusTone = (status: string) => status === 'verified' || status === 'monitoring' ? 'text-success'
  : status === 'degraded' || status === 'starting' ? 'text-warning'
    : status === 'unavailable' ? 'text-danger' : 'text-muted';

export default function SystemHealth() {
  const [status, setStatus] = useState<AutonomyStatus | null>(null);
  const [markets, setMarkets] = useState<MarketAvailabilityRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(false);

  const refresh = useCallback(async (manual = false) => {
    if (manual) setRefreshing(true);
    try {
      const [nextStatus, nextMarkets] = await Promise.all([fetchAutonomyStatus(), fetchMarketAvailability(true)]);
      setStatus(nextStatus);
      setMarkets(nextMarkets);
      setError(false);
    } catch { setError(true); }
    finally { setLoading(false); setRefreshing(false); }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void refresh(); }, 30_000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const verifiedTimeframes = markets.reduce((sum, market) => sum + (market.timeframes?.filter((item) => item.status === 'verified').length ?? 0), 0);
  const facts = [
    ['Worker state', status?.state ?? 'Unavailable'],
    ['Provider-verified markets', `${status?.verifiedMarkets ?? 0} / ${status?.registeredMarkets ?? 0}`],
    ['Verified market/timeframe checks', verifiedTimeframes],
    ['Analyses persisted', status?.analysesPersisted ?? 0],
    ['Signals published', status?.signalsPublished ?? 0],
    ['Outcome observations', status?.outcomesEvaluated ?? 0],
  ];

  return <section className="space-y-4" aria-busy={loading || refreshing}>
    <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-base font-semibold">Market intelligence health</h2><p className="mt-1 text-xs text-muted">Read-only monitoring, provider verification, analysis, and signal lifecycle diagnostics.</p></div><button type="button" onClick={() => void refresh(true)} disabled={refreshing} aria-label="Refresh market intelligence health" className="rounded-lg border border-border p-2 hover:bg-bg disabled:opacity-50"><RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} /></button></div>
    {error && <p role="alert" className="rounded-lg border border-danger/30 bg-danger/10 p-3 text-xs text-danger">One or more intelligence health sources could not be loaded. Displayed values may be stale.</p>}
    {!status && !loading ? <p className="rounded-lg border border-border bg-bg p-4 text-sm text-muted">Worker diagnostics are unavailable; no system state is assumed healthy.</p> : <>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{facts.map(([label, value]) => <article key={label} className="rounded-xl border border-border bg-surface p-4"><p className="text-xs text-muted">{label}</p><p className={`mt-2 text-lg font-semibold capitalize tabular-nums ${label === 'Worker state' ? statusTone(String(value)) : ''}`}>{loading ? 'Loading…' : value}</p></article>)}</div>
      <article className="rounded-xl border border-border bg-surface p-4"><h3 className="text-sm font-semibold">Worker cycle</h3><p className="mt-2 text-xs text-muted">Timeframes: {status?.monitoredTimeframes.join(', ') || 'Not configured'} · Last cycle: {status?.lastCycleAt ? new Date(status.lastCycleAt).toLocaleString() : 'Not yet run'} · Last analysis: {status?.lastAnalysisAt ? new Date(status.lastAnalysisAt).toLocaleString() : 'Not yet available'}</p>{status?.lastError && <p role="status" className="mt-2 text-xs text-warning">Latest issue: {status.lastError}</p>}</article>
      <section className="space-y-3"><h3 className="text-sm font-semibold">Market availability</h3><div className="grid gap-2 md:grid-cols-2">{markets.map((market) => <article key={market.symbol} className="rounded-lg border border-border bg-surface p-3"><div className="flex justify-between gap-3 text-xs"><strong>{market.symbol}</strong><span className={`capitalize ${statusTone(market.status)}`}>{market.status}</span></div><p className="mt-1 text-[11px] text-muted">{market.provider} · {market.sourceInstrument} · {market.reason ?? (market.checkedAt ? `Checked ${new Date(market.checkedAt).toLocaleString()}` : 'Not checked')}</p></article>)}</div>{!markets.length && !loading && <p className="text-xs text-muted">No provider availability records were returned.</p>}</section>
    </>}
  </section>;
}
