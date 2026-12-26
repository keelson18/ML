import { Activity, TrendingDown, TrendingUp, Zap } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { Candle, Signal, Timeframe } from '../../lib/types';
import { getStrategyAvailability, runAllLibraryStrategiesWithDiagnostics, STRATEGY_CATEGORIES } from '../../lib/strategies/index';
import { Input } from '../ui';
import PopupSelect from '../controls/PopupSelect';

interface Props {
  signals: Signal[];
  candles: Candle[];
  timeframe: Timeframe;
  dataVerified?: boolean;
}

const ICONS = {
  trend: TrendingUp,
  momentum: Zap,
  contrarian: TrendingDown,
  neutral: Activity,
  breakout: TrendingUp,
  volatility: Activity,
  institutional: Activity,
  adaptive: Zap,
} as const;

export default function StrategyLab({ signals, candles, timeframe, dataVerified = true }: Props) {
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [availabilityFilter, setAvailabilityFilter] = useState<'all' | 'ready' | 'signals'>('all');
  const [search, setSearch] = useState('');
  const strategyCandles = dataVerified ? candles : [];
  const availability = useMemo(() => getStrategyAvailability(strategyCandles, timeframe), [strategyCandles, timeframe]);
  const library = useMemo(() => runAllLibraryStrategiesWithDiagnostics(strategyCandles, timeframe), [strategyCandles, timeframe]);
  const librarySignals = library.signals;
  const signalsById = new Map<string, Signal[]>();
  for (const signal of librarySignals) {
    if (!signal.strategyId) continue;
    const matching = signalsById.get(signal.strategyId) ?? [];
    matching.push(signal);
    signalsById.set(signal.strategyId, matching);
  }
  const normalizedSearch = search.trim().toLowerCase();
  const visibleStrategies = availability.filter(({ strategy, eligible }) => {
    const matchesCategory = categoryFilter === 'all' || strategy.category === categoryFilter;
    const matchesAvailability = availabilityFilter === 'all'
      || (availabilityFilter === 'ready' && eligible && dataVerified)
      || (availabilityFilter === 'signals' && dataVerified && (signalsById.get(strategy.id) ?? []).some((signal) => signal.side !== 'neutral'));
    const matchesSearch = !normalizedSearch || `${strategy.name} ${strategy.description} ${strategy.type} ${strategy.category} ${strategy.id}`.toLowerCase().includes(normalizedSearch);
    return matchesCategory && matchesAvailability && matchesSearch;
  });

  return (
    <div className="page-frame space-y-6">
      <div className="page-heading">
        <div className="page-heading-copy">
          <div className="page-eyebrow"><Zap className="w-3.5 h-3.5" /> Research workspace</div>
          <h1>Strategy Library</h1>
          <p>Browse executable rule definitions and research triggers from the active {timeframe} candle set. Signals show rule conditions, not calibrated probabilities or performance. Pattern detections remain evidence, not executable strategies.</p>
          <p className="mt-2 text-xs text-muted">Diagnostics use boundary-closed candles. Rule triggers are research evidence, not calibrated probabilities or executable trade instructions.</p>
          {!dataVerified && <p role="alert" className="mt-3 rounded-lg border border-warning/30 bg-warning/10 p-3 text-xs text-warning">Analysis paused. Current rule triggers and pattern evidence are hidden until market data can be verified.</p>}
        </div>
        <div className="text-xs text-muted">{candles.length} candles loaded</div>
      </div>

      <div className="space-y-6">
        <section className="flex flex-wrap items-end gap-3 rounded-xl border border-border bg-surface p-4" aria-label="Filter strategy library">
          <label className="min-w-48 flex-1 text-xs font-medium text-muted">Search strategies
            <Input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Name, category, or rule type" className="mt-1 block min-h-0 w-full rounded-lg border border-border bg-bg px-3 py-2 text-sm text-text placeholder:text-muted/60 shadow-none focus-visible:ring-0" />
          </label>
          <label className="text-xs font-medium text-muted">Category
            <PopupSelect ariaLabel="Strategy category" value={categoryFilter} onChange={setCategoryFilter} className="mt-1 block min-w-40" options={[{ value: 'all', label: 'All categories' }, ...STRATEGY_CATEGORIES.map((category) => ({ value: category, label: category }))]} />
          </label>
          <label className="text-xs font-medium text-muted">Show
            <PopupSelect ariaLabel="Strategy availability" value={availabilityFilter} onChange={(value) => setAvailabilityFilter(value as typeof availabilityFilter)} className="mt-1 block min-w-40" options={[{ value: 'all', label: 'All strategies' }, { value: 'ready', label: 'Ready with enough data' }, { value: 'signals', label: 'With active signals' }]} />
          </label>
          <span className="pb-2 text-xs text-muted" aria-live="polite">{visibleStrategies.length} of {availability.length} strategies</span>
        </section>
        {dataVerified && library.failures.length > 0 && <div role="alert" className="rounded-lg border border-warning/30 bg-warning/10 p-3 text-xs text-warning">
          {library.failures.length} strategy detector(s) failed; their outputs are unavailable and cannot be treated as evidence.
          <ul className="mt-2 list-inside list-disc">{library.failures.map((failure) => <li key={failure.strategyId}>{failure.strategy} ({failure.strategyId}): {failure.message}</li>)}</ul>
        </div>}
        {STRATEGY_CATEGORIES.map((category) => {
          const categoryStrategies = visibleStrategies.filter(({ strategy }) => strategy.category === category);
          if (!categoryStrategies.length) return null;
          return (
            <section key={category} className="space-y-3">
              <div className="flex items-center justify-between"><h2 className="text-sm font-semibold">{category}</h2><span className="text-xs text-muted">{categoryStrategies.length} strategies</span></div>
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {categoryStrategies.map(({ strategy, eligible, reason }) => {
                  const Icon = ICONS[strategy.type];
                  const activeSignals = (signalsById.get(strategy.id) ?? []).filter((signal) => signal.side !== 'neutral');
                  return (
                    <article key={strategy.id} className="bg-surface border border-border rounded-xl p-4">
                      <div className="flex items-start gap-3">
                        <div className="w-8 h-8 rounded-lg bg-primary/15 flex items-center justify-center shrink-0"><Icon className="w-4 h-4 text-primary" /></div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-3">
                            <div className="text-sm font-medium">{strategy.name}</div>
                            <span className={`text-xs font-medium ${!dataVerified ? 'text-warning' : eligible ? 'text-success' : 'text-muted'}`}>{!dataVerified ? 'PAUSED' : eligible ? 'READY' : 'UNAVAILABLE'}</span>
                          </div>
                          <div className="text-xs text-muted mt-1">{strategy.type} · v{strategy.version} · min {strategy.minCandles} candles{strategy.requiresVolume ? ' · volume required' : ''}</div>
                        </div>
                      </div>
                      <p className="text-xs text-muted mt-3 mb-3">{strategy.description}</p>
                      {!dataVerified ? <div className="text-xs text-muted">Rule evaluation is withheld until the market feed is verified.</div> : activeSignals.length > 0 ? (
                        <div className="space-y-1">
                          {activeSignals.slice(0, 3).map((signal, index) => <div key={`${signal.strategyId}-${index}`} className="flex items-center gap-2 text-xs"><span className={`w-2 h-2 rounded-full ${signal.side === 'buy' ? 'bg-success' : 'bg-danger'}`} /><span className="flex-1 truncate text-muted">{signal.reason}</span><span className="uppercase text-xs">{signal.side}</span></div>)}
                        </div>
                      ) : <div className="text-xs text-muted">{eligible ? 'No active signal on the latest candle.' : reason}</div>}
                    </article>
                  );
                })}
              </div>
            </section>
          );
        })}
        {visibleStrategies.length === 0 && <p className="rounded-xl border border-border bg-surface p-6 text-center text-sm text-muted">No strategies match these filters. Change the search or filter selection.</p>}
      </div>

      <div className="bg-surface border border-border rounded-xl p-4">
        <h2 className="text-xs font-medium text-muted mb-3">Evidence sources</h2>
        <div className="flex flex-wrap gap-2 text-xs text-muted">{(dataVerified ? signals.filter((signal) => !signal.strategyId) : []).map((signal, index) => <span key={`${signal.strategy}-${index}`} className="px-2 py-1 rounded bg-bg border border-border">{signal.strategy}</span>)}</div>
        {!dataVerified ? <div className="text-xs text-muted">Pattern evidence is hidden while market data is unverified.</div> : !signals.some((signal) => !signal.strategyId) && <div className="text-xs text-muted">No pattern evidence detected on the active candle set.</div>}
      </div>
    </div>
  );
}
