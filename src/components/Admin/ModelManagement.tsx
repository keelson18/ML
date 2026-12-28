import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Brain, CheckCircle2, RefreshCw, RotateCcw, ShieldCheck, Sparkles } from 'lucide-react';
import { mlApi } from '../../api';
import { approveAdminMLModel, fetchAdminMLModelStatus, retrainAdminMLModel, rollbackAdminMLModel, type AdminMLModelEvidence, type AdminMLModelStatus } from '../../lib/backend-api';
import { getCanonicalMarketUniverse } from '../../lib/markets';
import { TIMEFRAMES, type Timeframe } from '../../lib/types';

interface ModelRecord { model_version: string; last_seen: string }
type ActionKind = 'retrain' | 'approve' | 'rollback' | null;
const pct = (value: number | null | undefined) => value === null || value === undefined || !Number.isFinite(value) ? '—' : value.toFixed(3) + '%';
const metric = (value: number | null | undefined) => value === null || value === undefined || !Number.isFinite(value) ? '—' : value.toFixed(3);

function EvidenceCard({ title, model, active = false }: { title: string; model: AdminMLModelEvidence | null; active?: boolean }) {
  if (!model) return <section className="rounded-xl border border-dashed border-border p-4"><h3 className="text-sm font-semibold">{title}</h3><p className="mt-2 text-xs text-muted">No model evidence available for this selection.</p></section>;
  const costs = model.costAssumptions;
  const regimes = Object.entries(model.testMetrics.regimeMetrics ?? {});
  return <section className="rounded-xl border border-border bg-bg/50 p-4 space-y-3">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div><h3 className="text-sm font-semibold">{title}</h3><p className="mt-1 break-all text-xs text-muted">Version {model.version}</p></div>
      <span className={'rounded-full border px-2.5 py-1 text-[10px] font-semibold uppercase ' + (active ? 'border-success/30 text-success' : model.approval.approved ? 'border-success/30 text-success' : 'border-warning/30 text-warning')}>{active ? 'Active deployment' : model.edgeStatus}</span>
    </div>
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      <Metric label="Test accuracy" value={metric(model.testMetrics.accuracy)} />
      <Metric label="Macro F1" value={metric(model.testMetrics.macroF1)} />
      <Metric label="Brier score" value={metric(model.testMetrics.brierScore)} />
      <Metric label="Log loss" value={metric(model.testMetrics.logLoss)} />
      <Metric label="Net return after costs" value={pct(model.testMetrics.expectedNetReturnPct)} />
      <Metric label="Actionable test trades" value={model.testMetrics.expectedNetReturnSamples ?? '—'} />
      <Metric label="Calibration samples" value={model.calibrationSamples ?? '—'} />
      <Metric label="Calibrated" value={model.calibrated ? 'Yes' : 'No'} />
    </div>
    <div className="rounded-lg border border-border bg-surface p-3">
      <div className="text-xs font-semibold">Execution-cost evidence</div>
      {costs ? <div className="mt-2 grid grid-cols-1 gap-1 text-xs text-muted sm:grid-cols-3">
        <span>Fee / side: {costs.feeRatePerSide === undefined ? '—' : (costs.feeRatePerSide * 100).toFixed(4) + '%'}</span>
        <span>Full spread: {costs.spreadRateRoundTrip === undefined ? '—' : (costs.spreadRateRoundTrip * 100).toFixed(4) + '%'}</span>
        <span>Slippage / side: {costs.slippageRatePerSide === undefined ? '—' : (costs.slippageRatePerSide * 100).toFixed(4) + '%'}</span>
      </div> : <p className="mt-1 text-xs text-warning">No verified per-symbol cost assumptions stored.</p>}
    </div>
    {regimes.length > 0 && <div><h4 className="text-xs font-semibold">Held-out performance by market regime</h4><div className="mt-2 overflow-x-auto"><table className="w-full min-w-[520px] text-left text-xs"><thead className="text-muted"><tr><th className="py-2 pr-3">Regime</th><th className="py-2 pr-3">Samples</th><th className="py-2 pr-3">Accuracy</th><th className="py-2 pr-3">Balanced accuracy</th><th className="py-2 pr-3">Macro F1</th></tr></thead><tbody>{regimes.map(([name, row]) => <tr key={name} className="border-t border-border/60"><td className="py-2 pr-3">{name}</td><td className="py-2 pr-3">{row.samples}</td><td className="py-2 pr-3">{metric(row.accuracy)}</td><td className="py-2 pr-3">{metric(row.balancedAccuracy)}</td><td className="py-2 pr-3">{metric(row.macroF1)}</td></tr>)}</tbody></table></div></div>}
    <div className="border-t border-border/60 pt-2 text-[11px] text-muted">Trained {model.trainedAt ? new Date(model.trainedAt).toLocaleString() : '—'} · Calibration: {model.calibrationMethod ?? 'unavailable'} · Dataset: {model.trainingDatasetId || '—'}</div>
    {!model.approval.approved && model.approval.blockers.length > 0 && <div className="rounded-lg border border-warning/30 bg-warning/5 p-3"><p className="text-xs font-semibold text-warning">Approval blockers</p><ul className="mt-1 list-disc space-y-1 pl-4 text-xs text-muted">{model.approval.blockers.map((blocker) => <li key={blocker}>{blocker}</li>)}</ul></div>}
  </section>;
}

function Metric({ label, value }: { label: string; value: string | number }) {
  return <div className="rounded-lg border border-border/70 bg-surface p-2"><p className="text-[10px] text-muted">{label}</p><p className="mt-1 text-sm font-semibold tabular-nums">{value}</p></div>;
}

export default function ModelManagement() {
  const markets = useMemo(() => getCanonicalMarketUniverse().filter((market) => market.isActive), []);
  const [symbol, setSymbol] = useState(markets[0]?.symbol ?? 'BTCUSD');
  const [timeframe, setTimeframe] = useState<Timeframe>('1h');
  const [versions, setVersions] = useState<ModelRecord[]>([]);
  const [status, setStatus] = useState<AdminMLModelStatus | null>(null);
  const [candidateVersion, setCandidateVersion] = useState('');
  const [reason, setReason] = useState('');
  const [confirmCosts, setConfirmCosts] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<ActionKind>(null);
  const [loadError, setLoadError] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [lastResult, setLastResult] = useState<unknown>(null);

  const fetchStatus = async () => {
    setLoading(true);
    try {
      const [nextStatus, observed] = await Promise.all([
        fetchAdminMLModelStatus(symbol, timeframe),
        mlApi.getVersions(),
      ]);
      setStatus(nextStatus);
      const unique = new Map<string, ModelRecord>();
      for (const item of observed.versions) if (!unique.has(item.model_version)) {
        unique.set(item.model_version, { model_version: item.model_version, last_seen: item.created_at });
      }
      setVersions(Array.from(unique.values()));
      setLoadError('');
      if (nextStatus.latestCandidate?.version && !candidateVersion) setCandidateVersion(nextStatus.latestCandidate.version);
    } catch (cause) {
      setStatus(null);
      setLoadError(cause instanceof Error ? cause.message : 'Model status could not be loaded.');
    } finally { setLoading(false); }
  };

  useEffect(() => { void fetchStatus(); }, [symbol, timeframe]);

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
      await fetchStatus();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The model lifecycle action failed.');
    } finally { setBusy(null); }
  };

  return <div className="space-y-5">
    <section className="rounded-xl border border-border bg-bg/50 p-4 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div><h2 className="text-base font-semibold">ML deployment & lifecycle</h2><p className="mt-1 max-w-3xl text-xs leading-relaxed text-muted">Review the active deployment, candidate evidence and immutable approval history. Retraining creates a candidate only; it never silently replaces the active model.</p></div>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-border px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-muted"><ShieldCheck className="h-3.5 w-3.5" /> Admin only</span>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-xs font-medium">Instrument<select value={symbol} onChange={(event) => setSymbol(event.target.value)} className="mt-1 block w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm">{markets.map((market) => <option key={market.symbol} value={market.symbol}>{market.label} · {market.symbol}</option>)}</select></label>
        <label className="text-xs font-medium">Timeframe<select value={timeframe} onChange={(event) => setTimeframe(event.target.value as Timeframe)} className="mt-1 block w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm">{TIMEFRAMES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-xs text-muted">{status?.generatedAt ? 'Status refreshed ' + new Date(status.generatedAt).toLocaleTimeString() : 'Deployment status not loaded'}</p><button type="button" onClick={() => void fetchStatus()} disabled={loading} className="inline-flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-xs font-semibold disabled:opacity-50"><RefreshCw className={'h-3.5 w-3.5 ' + (loading ? 'animate-spin' : '')} /> Refresh status</button></div>
      {loadError && <p role="alert" className="text-xs text-danger">{loadError}</p>}
      {!loading && !loadError && status && <div className="grid gap-3 lg:grid-cols-2"><EvidenceCard title="Active model" model={status.activeModel} active /><EvidenceCard title="Latest candidate" model={status.latestCandidate} /></div>}
      {status?.activeDeployment && <div className="rounded-lg border border-border bg-surface p-3"><p className="text-xs font-semibold">Latest deployment event</p><p className="mt-1 text-xs text-muted">Version {status.activeDeployment.version} · {status.activeDeployment.action} · {new Date(status.activeDeployment.deployedAt).toLocaleString()}</p><p className="mt-1 text-xs text-muted">Reason: {status.activeDeployment.reason}</p></div>}
      {!loading && !loadError && !status?.activeDeployment && <p className="rounded-lg border border-dashed border-border p-3 text-xs text-muted">No deployment has been approved for this symbol and timeframe. Candidate models are not active.</p>}
    </section>

    <section className="rounded-xl border border-border bg-bg/50 p-4 space-y-4">
      <div><h3 className="text-sm font-semibold">Controlled model actions</h3><p className="mt-1 text-xs text-muted">Every action is authenticated, admin-only and recorded with an audit reason. These controls do not place trades.</p></div>
      <label className="block text-xs font-medium">Candidate version (exact version to approve)<input value={candidateVersion} onChange={(event) => setCandidateVersion(event.target.value)} maxLength={100} placeholder="Version returned by retraining" className="mt-1 block w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm" /></label>
      <label className="block text-xs font-medium">Audit reason<textarea value={reason} onChange={(event) => setReason(event.target.value)} maxLength={300} rows={2} placeholder="Explain why this model should be retrained, approved or rolled back." className="mt-1 block w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm" /><span className="mt-1 block text-right text-[10px] text-muted">{reason.trim().length}/300 characters · minimum 3</span></label>
      <label className="flex items-start gap-2 rounded-lg border border-border bg-surface p-3 text-xs"><input type="checkbox" checked={confirmCosts} onChange={(event) => setConfirmCosts(event.target.checked)} className="mt-0.5" /><span>I confirm the server's per-symbol commission, full bid/ask spread and slippage settings reflect the intended execution venue. Missing cost configuration blocks retraining.</span></label>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={!!busy || !validReason || !confirmCosts} onClick={() => void runAction('retrain')} className="inline-flex items-center gap-2 rounded-lg bg-primary px-3 py-2 text-xs font-semibold text-black disabled:opacity-50"><Sparkles className="h-3.5 w-3.5" />{busy === 'retrain' ? 'Retraining…' : 'Train candidate'}</button>
        <button type="button" disabled={!!busy || !validReason || !candidateVersion.trim()} onClick={() => void runAction('approve')} className="inline-flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-xs font-semibold disabled:opacity-50"><CheckCircle2 className="h-3.5 w-3.5" />{busy === 'approve' ? 'Approving…' : 'Approve candidate'}</button>
        <button type="button" disabled={!!busy || !validReason || !status?.activeDeployment} onClick={() => void runAction('rollback')} className="inline-flex items-center gap-2 rounded-lg border border-danger/40 px-3 py-2 text-xs font-semibold text-danger disabled:opacity-50"><RotateCcw className="h-3.5 w-3.5" />{busy === 'rollback' ? 'Rolling back…' : 'Rollback previous'}</button>
      </div>
      <p className="text-[11px] text-muted">Approval requires calibration, both benchmark comparisons, sufficient statistical evidence and positive held-out net returns after verified execution costs. Rollback is limited to the previous compatible deployment.</p>
      {message && <p role="status" className="flex items-center gap-2 text-xs text-success"><CheckCircle2 className="h-4 w-4" />{message}</p>}
      {error && <p role="alert" className="flex items-start gap-2 text-xs text-danger"><AlertTriangle className="h-4 w-4 shrink-0" />{error}</p>}
      {lastResult !== null && <pre className="max-h-64 overflow-auto rounded-lg border border-border bg-surface p-3 text-[11px] text-muted">{JSON.stringify(lastResult, null, 2)}</pre>}
    </section>

    <section className="rounded-xl border border-border bg-bg/50 p-4 space-y-3">
      <div><h3 className="text-sm font-semibold">Immutable deployment history</h3><p className="mt-1 text-xs text-muted">Approval and rollback events recorded by the server for this instrument and timeframe.</p></div>
      {!status?.history.length ? <p className="text-xs text-muted">No deployment events recorded.</p> : <div className="space-y-2">{status.history.map((event) => <div key={event.id} className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-border bg-surface p-3"><div><p className="text-xs font-semibold">{event.action.toUpperCase()} · {event.version}</p><p className="mt-1 text-xs text-muted">{event.reason}</p></div><time className="text-[10px] text-muted">{new Date(event.occurredAt).toLocaleString()}</time></div>)}</div>}
    </section>

    <section className="space-y-3">
      <div><h3 className="text-sm font-semibold">Observed prediction versions</h3><p className="mt-1 text-xs text-muted">Prediction records are operational observations, not proof that a version is approved or active.</p></div>
      {versions.length === 0 ? <p className="text-xs text-muted">{loading ? 'Loading…' : 'No prediction versions observed.'}</p> : <div className="space-y-2">{versions.map((item) => <div key={item.model_version} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-bg/50 px-4 py-3"><div className="flex min-w-0 items-center gap-3"><Brain className="h-4 w-4 text-primary" /><div className="min-w-0"><div className="text-xs font-medium">Version {item.model_version}</div></div></div><span className="text-xs text-muted">Last seen {new Date(item.last_seen).toLocaleDateString()}</span></div>)}</div>}
    </section>
  </div>;
}
