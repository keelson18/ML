import { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, RefreshCw, Search, TrendingDown, TrendingUp } from 'lucide-react';
import type { Timeframe } from '../../lib/types';
import type { BackendDecision } from '../../lib/backend-api';
import { confidenceColor, confidencePercent } from '../../lib/confidence-presentation';
import { fetchTradingSignal, fetchTradingSignals, type SignalLifecycleEvent, type SignalOutcomeObservation, type TradingSignalRecord } from '../../lib/backend-api';
import PageFrame from '../PageFrame';
import { Button } from '../ui';

type Filter = 'active' | 'invalidated' | 'expired' | 'outcome_recorded';
const FILTERS: Filter[] = ['active', 'invalidated', 'expired', 'outcome_recorded'];
const money = (value: number | null) => value === null ? 'Not available' : value.toLocaleString(undefined, { maximumFractionDigits: 6 });

interface Props {
  symbol: string;
  timeframe: Timeframe;
  decision: BackendDecision | null;
  onOpenChart: (symbol: string, timeframe: Timeframe) => void;
}

export default function SignalIntelligence({ symbol, timeframe, decision, onOpenChart }: Props) {
  const [filter, setFilter] = useState<Filter>('active');
  const [signals, setSignals] = useState<TradingSignalRecord[]>([]);
  const [count, setCount] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [history, setHistory] = useState<SignalLifecycleEvent[]>([]);
  const [outcomes, setOutcomes] = useState<SignalOutcomeObservation[]>([]);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refreshRequestId = useRef(0);
  const detailRequestId = useRef(0);

  const refresh = useCallback(async () => {
    const requestId = ++refreshRequestId.current;
    setLoading(true);
    setError(null);
    try {
      const result = await fetchTradingSignals({ status: filter, symbol, timeframe, limit: 50 });
      if (requestId !== refreshRequestId.current) return;
      setSignals(result.signals);
      setCount(result.count);
      setSelected((current) => result.signals.some((item) => item.id === current) ? current : result.signals[0]?.id ?? null);
    } catch (cause) {
      if (requestId !== refreshRequestId.current) return;
      setSignals([]);
      setCount(0);
      setSelected(null);
      setError(cause instanceof Error ? cause.message : 'Persisted signal history is unavailable.');
    } finally {
      if (requestId === refreshRequestId.current) setLoading(false);
    }
  }, [filter, symbol, timeframe]);

  useEffect(() => {
    void refresh();
    return () => { refreshRequestId.current += 1; };
  }, [refresh]);
  useEffect(() => {
    const requestId = ++detailRequestId.current;
    if (!selected) { setHistory([]); setOutcomes([]); setDetailLoading(false); return; }
    let current = true;
    setHistory([]);
    setOutcomes([]);
    setError(null);
    setDetailLoading(true);
    void fetchTradingSignal(selected).then((result) => {
      if (!current || requestId !== detailRequestId.current) return;
      setHistory(result.history);
      setOutcomes(result.outcomes);
    }).catch((cause: unknown) => {
      if (current && requestId === detailRequestId.current) setError(cause instanceof Error ? cause.message : 'Signal detail is unavailable.');
    }).finally(() => {
      if (current && requestId === detailRequestId.current) setDetailLoading(false);
    });
    return () => { current = false; detailRequestId.current += 1; };
  }, [selected]);

  const activeCount = filter === 'active' ? count : '—';
  const selectedSignal = signals.find((signal) => signal.id === selected) ?? null;
  const lastOutcome = outcomes.at(-1);

  return <PageFrame title="Signal Intelligence" eyebrow="Observe · Explain · Evaluate"
    description="Persisted market decisions and signal outcomes. Signals describe analytical findings; no account, position, order or fill is created."
    icon={Activity}
    actions={<Button variant="outline" type="button" onClick={() => void refresh()} disabled={loading} className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-border bg-transparent px-3 text-xs font-medium hover:bg-surface disabled:opacity-50"><RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />Refresh signals</Button>}>
    <section className="rounded-xl border border-border bg-surface p-4" aria-label="Signal overview">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><p className="text-xs text-muted">{filter === 'active' ? 'Active signals' : `${filter.replace('_', ' ')} signals`}</p><p className="mt-1 text-xl font-semibold tabular-nums">{loading ? '—' : activeCount}</p></div>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Filter signal lifecycle">
          {FILTERS.map((item) => <Button key={item} variant="ghost" size="sm" type="button" aria-pressed={filter === item} onClick={() => setFilter(item)} className={`min-h-9 rounded-lg border px-3 text-xs capitalize hover:bg-transparent ${filter === item ? 'border-primary/40 bg-primary/10 text-primary hover:text-primary' : 'border-border bg-transparent text-muted hover:text-text'}`}>{item.replace('_', ' ')}</Button>)}
        </div>
      </div>
    </section>

    {decision?.decisionTrace && <section className="grid gap-3 rounded-xl border border-primary/20 bg-primary/5 p-4 md:grid-cols-2" aria-label="Canonical decision trace">
      <div><p className="text-xs font-semibold uppercase tracking-wide text-primary">Canonical analysis · {decision.decision}</p><p className="mt-1 text-sm">{decision.decisionTrace.chartRead?.summary ?? decision.explanation}</p>
        {decision.decisionTrace.aggregateDirection && <p className="mt-2 text-xs text-muted">Directional confluence: {decision.decisionTrace.aggregateDirection.direction} ({decision.decisionTrace.aggregateDirection.score.toFixed(2)}) · support {decision.decisionTrace.aggregateDirection.supporting.join(', ') || 'none'} · opposition {decision.decisionTrace.aggregateDirection.opposing.join(', ') || 'none'}</p>}
      </div><div><p className="text-xs font-semibold">Decision gates</p><ul className="mt-1 space-y-1 text-xs text-muted">{decision.decisionTrace.gates.map((gate) => <li key={gate.name}><strong className={gate.passed ? 'text-success' : 'text-warning'}>{gate.passed ? 'Passed' : 'Blocked'} · {gate.name}:</strong> {gate.reason}</li>)}</ul></div>
    </section>}

    {error && <div role="alert" className="rounded-lg border border-warning/30 bg-warning/5 p-3 text-sm text-warning">{error}</div>}
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1.2fr)_minmax(320px,.8fr)]">
      <section className="overflow-hidden rounded-xl border border-border bg-surface" aria-label="Persisted signal records">
        <div className="flex items-center gap-2 border-b border-border px-4 py-3 text-xs font-medium text-muted"><Search className="h-3.5 w-3.5" />Signal records · {count} matching</div>
        <div className="max-h-[620px] overflow-auto">
          {loading ? <p className="p-5 text-sm text-muted">Loading persisted signals…</p> : !signals.length ? <p className="p-5 text-sm text-muted">No {filter.replace('_', ' ')} signals have been persisted. Only fresh, provider-verified closed candles are analyzed.</p> :
            <table className="w-full min-w-[650px] text-left text-xs">
              <thead className="sticky top-0 bg-surface text-muted"><tr className="border-b border-border"><th className="px-3 py-2">Instrument</th><th className="px-3 py-2">Direction</th><th className="px-3 py-2">Timeframe</th><th className="px-3 py-2">Reference</th><th className="px-3 py-2">Confidence score</th><th className="px-3 py-2">Observed</th></tr></thead>
              <tbody>{signals.map((signal) => <tr key={signal.id} aria-selected={selected === signal.id} className={`cursor-pointer border-b border-border/50 hover:bg-bg/70 ${selected === signal.id ? 'bg-primary/5' : ''}`} onClick={() => setSelected(signal.id)}>
                <td className="px-3 py-3 font-medium">{signal.symbol}<span className="mt-0.5 block text-xs capitalize text-muted">{signal.asset_class}</span></td>
                <td className={`px-3 py-3 font-semibold ${signal.direction === 'BUY' ? 'text-success' : 'text-danger'}`}>{signal.direction === 'BUY' ? <TrendingUp className="mr-1 inline h-3.5 w-3.5" /> : <TrendingDown className="mr-1 inline h-3.5 w-3.5" />}{signal.direction}</td>
                <td className="px-3 py-3">{signal.timeframe}</td><td className="px-3 py-3 tabular-nums">{money(signal.reference_price)}</td>
                <td className={`px-3 py-3 tabular-nums ${confidenceColor(confidencePercent(signal.confidence_score))}`}>{confidencePercent(signal.confidence_score).toFixed(1)}%</td>
                <td className="px-3 py-3 text-muted">{new Date(signal.signal_time).toLocaleString()}</td>
              </tr>)}</tbody>
            </table>}
        </div>
      </section>

      <section className="space-y-4 rounded-xl border border-border bg-surface p-4" aria-label="Selected signal details">
        {!selectedSignal ? <p className="text-sm text-muted">Select a persisted signal to inspect its evidence and lifecycle.</p> : <>
          <div className="flex items-start justify-between gap-3"><div><p className="text-xs text-muted">Signal detail</p><h2 className="mt-1 text-lg font-semibold">{selectedSignal.symbol} <span className={selectedSignal.direction === 'BUY' ? 'text-success' : 'text-danger'}>{selectedSignal.direction}</span></h2><p className="mt-1 text-xs text-muted">{selectedSignal.timeframe} · {selectedSignal.status.replace('_', ' ')} · {selectedSignal.strategy_version}</p></div><Button variant="outline" type="button" onClick={() => onOpenChart(selectedSignal.symbol, selectedSignal.timeframe)} className="min-h-9 shrink-0 rounded-lg border border-border bg-transparent px-3 text-xs hover:border-primary/40">Open chart</Button></div>
          <dl className="grid grid-cols-2 gap-3 text-xs"><Metric label="Reference price" value={money(selectedSignal.reference_price)} /><Metric label="Entry level" value={money(selectedSignal.entry_level)} /><Metric label="Invalidation" value={money(selectedSignal.invalidation_level)} /><Metric label="Expires" value={new Date(selectedSignal.expires_at).toLocaleString()} /><Metric label="Confidence" value={`${confidencePercent(selectedSignal.confidence_score).toFixed(1)}% · score`} /><Metric label="Targets" value={selectedSignal.targets.length ? selectedSignal.targets.map((target) => money(target.price)).join(', ') : 'Not specified'} /></dl>
          <div><h3 className="text-xs font-semibold">Supporting evidence</h3>{selectedSignal.evidence.length ? <ul className="mt-2 space-y-2">{selectedSignal.evidence.map((evidence, index) => <li key={`${evidence.source}-${index}`} className="rounded-lg bg-bg/60 p-2.5 text-xs"><span className="font-medium">{evidence.source}</span><p className="mt-1 text-muted">{evidence.explanation}</p></li>)}</ul> : <p className="mt-2 text-xs text-muted">No evidence detail was recorded.</p>}</div>
          {selectedSignal.contradictions.length > 0 && <div><h3 className="text-xs font-semibold text-warning">Conflicting evidence</h3><ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-muted">{selectedSignal.contradictions.map((item, index) => <li key={`${index}-${item}`}>{item}</li>)}</ul></div>}
          <div><h3 className="text-xs font-semibold">Lifecycle</h3>{detailLoading ? <p className="mt-2 text-xs text-muted">Loading signal history…</p> : history.length ? <ol className="mt-2 space-y-2">{history.map((event, index) => <li key={`${event.to_state}-${index}`} className="border-l border-border pl-3 text-xs"><span className="font-medium capitalize">{event.to_state.replace('_', ' ')}</span><span className="ml-2 text-muted">{new Date(event.occurred_at).toLocaleString()}</span><p className="mt-1 text-muted">{event.reason}</p></li>)}</ol> : <p className="mt-2 text-xs text-muted">No lifecycle events recorded.</p>}</div>
          <div><h3 className="text-xs font-semibold">Outcome evaluation</h3>{lastOutcome ? <p className="mt-2 text-xs text-muted">Move {lastOutcome.move_pct.toFixed(2)}% · maximum favourable {lastOutcome.max_favourable_pct.toFixed(2)}% · maximum adverse {lastOutcome.max_adverse_pct.toFixed(2)}% · {lastOutcome.completed ? `complete${lastOutcome.terminal_reason ? ` · ${lastOutcome.terminal_reason}` : ''}` : 'in progress'}. Source: {lastOutcome.data_provider} / {lastOutcome.dataset_id}. Fees and slippage are not included.</p> : <p className="mt-2 text-xs text-muted">{selectedSignal.status === 'active' ? 'Awaiting subsequent verified closed candles.' : 'No outcome observations are available.'}</p>}</div>
        </>}
      </section>
    </div>
  </PageFrame>;
}

function Metric({ label, value }: { label: string; value: string }) {
  return <div className="rounded-lg bg-bg/60 p-2.5"><dt className="text-xs text-muted">{label}</dt><dd className="mt-1 break-words font-medium tabular-nums">{value}</dd></div>;
}
