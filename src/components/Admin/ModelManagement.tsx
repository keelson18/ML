import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Brain, CheckCircle2, RefreshCw, RotateCcw, ShieldCheck, Sparkles } from 'lucide-react';
import { mlApi } from '../../api';
import { approveAdminMLModel, retrainAdminMLModel, rollbackAdminMLModel } from '../../lib/backend-api';
import { getCanonicalMarketUniverse } from '../../lib/markets';
import { TIMEFRAMES, type Timeframe } from '../../lib/types';

interface ModelRecord { model_version: string; last_seen: string }
type ActionKind = 'retrain' | 'approve' | 'rollback' | null;

export default function ModelManagement() {
  const markets = useMemo(() => getCanonicalMarketUniverse().filter((market) => market.isActive), []);
  const [symbol, setSymbol] = useState(markets[0]?.symbol ?? 'BTCUSD');
  const [timeframe, setTimeframe] = useState<Timeframe>('1h');
  const [versions, setVersions] = useState<ModelRecord[]>([]);
  const [candidateVersion, setCandidateVersion] = useState('');
  const [reason, setReason] = useState('');
  const [confirmCosts, setConfirmCosts] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<ActionKind>(null);
  const [loadError, setLoadError] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [lastResult, setLastResult] = useState<unknown>(null);

  const fetchModels = async () => {
    setLoading(true);
    try {
      const response = await mlApi.getVersions();
      const unique = new Map<string, ModelRecord>();
      for (const item of response.versions) {
        if (!unique.has(item.model_version)) unique.set(item.model_version, { model_version: item.model_version, last_seen: item.created_at });
      }
      setVersions(Array.from(unique.values()));
      setLoadError('');
    } catch (cause) {
      setVersions([]);
      setLoadError(cause instanceof Error ? cause.message : 'Could not load observed model versions.');
    } finally { setLoading(false); }
  };

  useEffect(() => { void fetchModels(); }, []);

  const validReason = reason.trim().length >= 3 && reason.trim().length <= 300;
  const runAction = async (kind: Exclude<ActionKind, null>) => {
    if (!validReason || busy) return;
    setBusy(kind); setError(''); setMessage(''); setLastResult(null);
    try {
      let result;
      if (kind === 'retrain') {
        if (!confirmCosts) throw new Error('Confirm that configured per-symbol execution costs match the intended venue.');
        result = await retrainAdminMLModel(symbol, timeframe, reason.trim(), true);
        if (result.version) setCandidateVersion(result.version);
        setMessage(result.version ? 'Candidate ' + result.version + ' trained. It is not active until approved.' : 'Retraining request completed.');
      } else if (kind === 'approve') {
        if (!candidateVersion.trim()) throw new Error('Enter the exact candidate model version to approve.');
        result = await approveAdminMLModel(symbol, timeframe, candidateVersion.trim(), reason.trim());
        setMessage('Model ' + candidateVersion.trim() + ' is now the active deployment.');
      } else {
        result = await rollbackAdminMLModel(symbol, timeframe, reason.trim());
        setMessage(result.version ? 'Rollback completed. Active version: ' + result.version + '.' : 'Rollback completed.');
      }
      setLastResult(result);
      if (kind !== 'retrain') setCandidateVersion('');
      await fetchModels();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The model lifecycle action failed.');
    } finally { setBusy(null); }
  };

  return (
    <div className="space-y-5">
      <section className="rounded-xl border border-border bg-bg/50 p-4 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div><h2 className="text-base font-semibold">Model lifecycle control</h2><p className="mt-1 max-w-3xl text-xs leading-relaxed text-muted">Retrain a candidate, review held-out evidence, approve it, or roll back to the previous approved deployment. These controls call the protected admin API and do not place trades.</p></div>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-border px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-muted"><ShieldCheck className="h-3.5 w-3.5" /> Admin only</span>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <label className="text-xs font-medium">Instrument
            <select value={symbol} onChange={(event) => setSymbol(event.target.value)} className="mt-1 block w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm">
              {markets.map((market) => <option key={market.symbol} value={market.symbol}>{market.label} · {market.symbol}</option>)}
            </select>
          </label>
          <label className="text-xs font-medium">Training timeframe
            <select value={timeframe} onChange={(event) => setTimeframe(event.target.value as Timeframe)} className="mt-1 block w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm">
              {TIMEFRAMES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
            </select>
          </label>
          <label className="text-xs font-medium">Candidate version (for approval)
            <input value={candidateVersion} onChange={(event) => setCandidateVersion(event.target.value)} maxLength={100} placeholder="Exact version from retraining" className="mt-1 block w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm" />
          </label>
        </div>
        <label className="block text-xs font-medium">Audit reason (required for every action)
          <textarea value={reason} onChange={(event) => setReason(event.target.value)} maxLength={300} rows={2} placeholder="Explain why this model should be retrained, approved or rolled back." className="mt-1 block w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm" />
          <span className="mt-1 block text-right text-[10px] text-muted">{reason.trim().length}/300 characters · minimum 3</span>
        </label>
        <label className="flex items-start gap-2 rounded-lg border border-border bg-surface p-3 text-xs">
          <input type="checkbox" checked={confirmCosts} onChange={(event) => setConfirmCosts(event.target.checked)} className="mt-0.5" />
          <span>I confirm the server's per-symbol commission, full bid/ask spread and slippage settings reflect the intended execution venue. Missing cost configuration blocks retraining.</span>
        </label>
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={!!busy || !validReason || !confirmCosts} onClick={() => void runAction('retrain')} className="inline-flex items-center gap-2 rounded-lg bg-primary px-3 py-2 text-xs font-semibold text-black disabled:opacity-50"><Sparkles className="h-3.5 w-3.5" /> {busy === 'retrain' ? 'Retraining…' : 'Train candidate'}</button>
          <button type="button" disabled={!!busy || !validReason || !candidateVersion.trim()} onClick={() => void runAction('approve')} className="inline-flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-xs font-semibold disabled:opacity-50"><CheckCircle2 className="h-3.5 w-3.5" /> {busy === 'approve' ? 'Approving…' : 'Approve candidate'}</button>
          <button type="button" disabled={!!busy || !validReason} onClick={() => void runAction('rollback')} className="inline-flex items-center gap-2 rounded-lg border border-danger/40 px-3 py-2 text-xs font-semibold text-danger disabled:opacity-50"><RotateCcw className="h-3.5 w-3.5" /> {busy === 'rollback' ? 'Rolling back…' : 'Rollback previous'}</button>
        </div>
        <p className="text-[11px] text-muted">Approval is rejected by the server unless calibration, benchmark comparisons, sample evidence and positive held-out net returns after verified costs satisfy policy. Rollback is limited to the previous compatible deployment.</p>
        {message && <p role="status" className="flex items-center gap-2 text-xs text-success"><CheckCircle2 className="h-4 w-4" />{message}</p>}
        {error && <p role="alert" className="flex items-start gap-2 text-xs text-danger"><AlertTriangle className="h-4 w-4 shrink-0" />{error}</p>}
        {lastResult !== null && <pre className="max-h-64 overflow-auto rounded-lg border border-border bg-surface p-3 text-[11px] text-muted">{JSON.stringify(lastResult, null, 2)}</pre>}
      </section>
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div><h2 className="text-sm font-semibold">Observed prediction versions</h2><p className="mt-1 text-xs text-muted">Recent versions referenced by prediction records. This list is not the authoritative deployment history.</p></div>
          <button type="button" onClick={() => void fetchModels()} disabled={loading} aria-label="Refresh observed model versions" className="rounded-lg border border-border p-2 hover:border-primary/40 disabled:opacity-50"><RefreshCw className={'h-3.5 w-3.5 text-muted ' + (loading ? 'animate-spin' : '')} /></button>
        </div>
        {loadError && <p role="alert" className="text-xs text-warning">{loadError}</p>}
        {!loadError && !loading && versions.length === 0 && <div className="rounded-xl border border-dashed border-border p-8 text-center"><Brain className="mx-auto mb-2 h-5 w-5 text-muted" /><p className="text-sm font-medium">No model versions observed</p><p className="mt-1 text-xs text-muted">Versions appear after prediction records are written.</p></div>}
        <div className="space-y-2">{versions.map((item) => <div key={item.model_version} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-bg/50 px-4 py-3"><div className="flex min-w-0 items-center gap-3"><div className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary/10"><Brain className="h-4 w-4 text-primary" /></div><div className="min-w-0"><div className="text-sm font-medium">ML prediction model</div><div className="break-all text-xs text-muted">Version {item.model_version}</div></div></div><span className="shrink-0 text-xs text-muted">Last seen {new Date(item.last_seen).toLocaleDateString()}</span></div>)}</div>
      </section>
    </div>
  );
}
