import { useCallback, useEffect, useRef, useState } from 'react';
import { Star, Plus, X, RefreshCw, Search, ExternalLink, Check, Trash2 } from 'lucide-react';
import { formatMarketPrice, getMarket, getTrackedMarkets } from '../../lib/markets';
import { workspaceApi } from '../../api/workspace';
import { fetchCanonicalMarketData } from '../../lib/backend-api';
import { selectClosedCandles } from '../../lib/candle-clock';
import { ALL_MARKET_TYPES, getMarketTypeLabel } from '../../lib/markets';
import PopupSelect from '../controls/PopupSelect';
import type { MarketType } from '../../lib/types';

interface Props {
  userId?: string;
}

interface Quote {
  price: number;
  change: number | null;
  updatedAt: number;
}

export default function WatchlistsPage({ userId }: Props) {
  const [symbols, setSymbols] = useState<string[]>([]);
  const [quotes, setQuotes] = useState<Record<string, Quote>>({});
  const [loading, setLoading] = useState(true);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [adding, setAdding] = useState(false);
  const [pendingSymbols, setPendingSymbols] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<'all' | MarketType>('all');
  const [swipingSymbol, setSwipingSymbol] = useState<string | null>(null);
  const [swipeOffset, setSwipeOffset] = useState(0);
  const loadRequestId = useRef(0);
  const quoteRequestId = useRef(0);
  const saveRequestId = useRef(0);
  const activeUserIdRef = useRef<string | null>(null);
  const swipeStartRef = useRef<{ x: number; y: number } | null>(null);

  const load = useCallback(async () => {
    const requestId = ++loadRequestId.current;
    if (activeUserIdRef.current !== (userId ?? null)) {
      activeUserIdRef.current = userId ?? null;
      saveRequestId.current += 1;
      quoteRequestId.current += 1;
      setSymbols([]);
      setQuotes({});
      setPendingSymbols([]);
      setAdding(false);
      setSaving(false);
      setError(null);
    }
    if (!userId) {
      setSymbols([]);
      setError('Sign in to load your watchlist.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const nextSymbols = await workspaceApi.getWatchlist(userId);
      if (loadRequestId.current === requestId) setSymbols(nextSymbols);
    } catch (error) {
      if (loadRequestId.current === requestId) {
        setError(error instanceof Error ? error.message : 'Could not load your watchlist.');
      }
    } finally {
      if (loadRequestId.current === requestId) setLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    void load();
    return () => {
      loadRequestId.current += 1;
      saveRequestId.current += 1;
    };
  }, [load]);

  const loadQuotes = useCallback(async () => {
    const requestId = ++quoteRequestId.current;
    if (!symbols.length) {
      setQuotes({});
      setQuoteLoading(false);
      return;
    }
    setQuoteLoading(true);
    setQuotes({});
    try {
      const entries = await Promise.all(symbols.map(async (symbol) => {
        try {
          const response = await fetchCanonicalMarketData(symbol, '1d', 3);
          if (response.stale) return null;
          const candles = selectClosedCandles(response.candles, '1d', response.fetchedAt);
          const latest = candles.at(-1);
          if (!latest || !Number.isFinite(latest.close) || latest.close <= 0) return null;
          const previous = candles.at(-2);
          return [symbol, {
            price: latest.close,
            change: previous && previous.close > 0 ? ((latest.close - previous.close) / previous.close) * 100 : null,
            updatedAt: latest.time * 1000,
          }] as const;
        } catch {
          return null;
        }
      }));
      if (quoteRequestId.current !== requestId) return;
      setQuotes(Object.fromEntries(entries.filter((entry): entry is [string, Quote] => entry !== null)));
    } finally {
      if (quoteRequestId.current === requestId) setQuoteLoading(false);
    }
  }, [symbols]);

  const availableMarkets = getTrackedMarkets();
  const filteredMarkets = availableMarkets
    .filter((market) => (category === 'all' || market.marketType === category)
      && `${market.symbol} ${market.label}`.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((left, right) => left.symbol.localeCompare(right.symbol));
  const displayedSymbols = symbols;

  useEffect(() => { void loadQuotes(); return () => { quoteRequestId.current += 1; }; }, [loadQuotes]);

  const saveSymbols = async (next: string[]) => {
    if (!userId || activeUserIdRef.current !== userId) return;
    const requestId = ++saveRequestId.current;
    const ownerId = userId;
    setSaving(true);
    setError(null);
    try {
      await workspaceApi.saveWatchlist(ownerId, next);
      if (saveRequestId.current !== requestId || activeUserIdRef.current !== ownerId) return;
      setSymbols(next);
      setAdding(false);
    } catch (error) {
      if (saveRequestId.current === requestId && activeUserIdRef.current === ownerId) {
        setError(error instanceof Error ? error.message : 'Could not save your watchlist.');
      }
    } finally {
      if (saveRequestId.current === requestId && activeUserIdRef.current === ownerId) setSaving(false);
    }
  };

  return (
    <div className="page-frame space-y-6">
      <div className="page-heading">
        <div className="page-heading-copy"><div className="page-eyebrow"><Star className="w-3.5 h-3.5" /> Personal workspace</div><h1>Watchlists</h1><p>Monitor the latest completed daily close across your selected markets.</p></div>
        <button type="button" onClick={() => { void load(); }} disabled={loading} className="p-2 rounded-lg hover:bg-surface text-muted disabled:opacity-50" title="Refresh watchlist" aria-label="Refresh watchlist"><RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} /></button>
      </div>

      <section className="bg-surface border border-border rounded-xl p-4">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4"><h2 className="text-xs font-medium text-muted">Default Watchlist</h2><button type="button" onClick={() => { setPendingSymbols([]); setQuery(''); setCategory('all'); setAdding(true); }} disabled={saving} className="px-3 py-1.5 rounded-lg bg-primary text-black text-xs font-medium hover:opacity-90 transition-opacity flex items-center gap-1 disabled:opacity-50"><Plus className="w-3 h-3" /> Add Symbol</button></div>
        {error && <div role="alert" className="text-xs text-danger bg-danger/10 border border-danger/20 rounded-lg p-3 mb-4">{error}</div>}
        {adding && <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-3 sm:p-6" onMouseDown={(event) => { if (event.target === event.currentTarget) setAdding(false); }}>
          <section role="dialog" aria-modal="true" aria-labelledby="watchlist-market-picker-title" className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-2xl">
            <div className="flex items-center justify-between border-b border-border px-5 py-4">
              <div><h2 id="watchlist-market-picker-title" className="text-base font-semibold text-text">Add markets to watchlist</h2><p className="mt-1 text-xs text-muted">Choose one or more instruments across all supported market categories.</p></div>
              <button type="button" onClick={() => setAdding(false)} aria-label="Close market picker" className="rounded-lg p-2 text-muted hover:bg-bg hover:text-text"><X className="h-4 w-4" /></button>
            </div>
            <div className="flex flex-wrap gap-2 border-b border-border p-4">
              <label className="flex min-w-48 flex-1 items-center gap-2 rounded-lg border border-border bg-bg px-3"><Search className="h-4 w-4 text-muted" /><input autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search symbol or instrument name" aria-label="Search instruments" className="w-full bg-transparent py-2.5 text-sm text-text outline-none" /></label>
              <PopupSelect value={category} onChange={(value) => setCategory(value as typeof category)} ariaLabel="Filter instrument category" className="w-44" options={[{ value: 'all', label: 'All markets' }, ...ALL_MARKET_TYPES.map((marketType) => ({ value: marketType, label: getMarketTypeLabel(marketType) }))]} />
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-3">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {filteredMarkets.filter((market) => !symbols.includes(market.symbol)).map((market) => {
                  const checked = pendingSymbols.includes(market.symbol);
                  return <button key={market.symbol} type="button" disabled={saving} aria-pressed={checked}
                    onClick={() => setPendingSymbols((current) => checked
                      ? current.filter((item) => item !== market.symbol)
                      : symbols.length + current.length < 50 ? [...current, market.symbol] : current)}
                    className={`flex items-center gap-3 rounded-xl border p-3 text-left transition-colors ${checked ? 'border-primary bg-primary/10' : 'border-border bg-bg hover:border-primary/50'}`}>
                    <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded border ${checked ? 'border-primary bg-primary text-black' : 'border-border'}`}>{checked && <Check className="h-3.5 w-3.5" />}</span>
                    <span className="min-w-0 flex-1"><span className="block text-sm font-semibold text-text">{market.symbol}</span><span className="block truncate text-xs text-muted">{market.label}</span></span>
                    <span className="text-[10px] uppercase tracking-wide text-muted">{getMarketTypeLabel(market.marketType)}</span>
                  </button>;
                })}
              </div>
              {!filteredMarkets.filter((market) => !symbols.includes(market.symbol)).length && <p className="py-12 text-center text-sm text-muted">No available markets match your search.</p>}
            </div>
            <div className="flex items-center justify-between gap-3 border-t border-border px-5 py-4">
              <span className="text-xs text-muted">{pendingSymbols.length} selected · {symbols.length}/50 saved</span>
              <div className="flex gap-2"><button type="button" onClick={() => setAdding(false)} className="rounded-lg border border-border px-4 py-2 text-sm text-text hover:bg-bg">Cancel</button><button type="button" disabled={!pendingSymbols.length || saving} onClick={() => void saveSymbols([...symbols, ...pendingSymbols])} className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-black disabled:opacity-50">{saving ? 'Saving…' : 'Add selected'}</button></div>
            </div>
          </section>
        </div>}
        <p className="mb-2 text-xs text-muted sm:hidden">Swipe a row left to remove it.</p>{loading ? <div className="text-xs text-muted text-center py-8">Loading watchlist…</div> : symbols.length ? <div className="overflow-x-auto"><table className="watchlist-table w-full text-xs"><thead><tr className="border-b border-border text-muted"><th className="py-2 text-left">Instrument</th><th className="py-2 text-right">Latest close</th><th className="py-2 text-right">1D change</th><th className="py-2 text-right">Market</th><th className="py-2 text-right">Actions</th></tr></thead><tbody>{displayedSymbols.map((symbol) => { const market = getMarket(symbol); const quote = quotes[symbol];  return <tr key={symbol} tabIndex={0} aria-label={`Watchlist item ${symbol}. Press Delete to remove.`} onKeyDown={(event) => { if (!saving && event.key === 'Delete') void saveSymbols(symbols.filter((item) => item !== symbol)); }} className={`border-b border-border/50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary ${swipingSymbol === symbol ? 'is-swiping bg-danger/10' : ''}`} style={{ touchAction: 'pan-y', transform: swipingSymbol === symbol ? `translateX(-${swipeOffset}px)` : undefined, transition: 'transform 120ms ease' }} onTouchStart={(event) => { const touch = event.touches[0]; if (touch) { swipeStartRef.current = { x: touch.clientX, y: touch.clientY }; setSwipingSymbol(symbol); setSwipeOffset(0); } }} onTouchMove={(event) => { const start = swipeStartRef.current; const touch = event.touches[0]; if (start && touch && Math.abs(start.y - touch.clientY) < 30) setSwipeOffset(Math.min(120, Math.max(0, start.x - touch.clientX))); }} onTouchCancel={() => { swipeStartRef.current = null; setSwipingSymbol(null); setSwipeOffset(0); }} onTouchEnd={(event) => { const start = swipeStartRef.current; const touch = event.changedTouches[0]; swipeStartRef.current = null; setSwipeOffset(0); if (start && touch && start.x - touch.clientX > 80 && Math.abs(start.y - touch.y) < 60) setSwipingSymbol(symbol); else setSwipingSymbol(null); }}><td className="py-3"><div className="flex items-center gap-2"><button type="button" aria-label={`Open ${symbol} chart`} onClick={() => window.dispatchEvent(new CustomEvent('qi:navigate-market', { detail: { symbol } }))} className="font-medium text-left hover:text-primary">{symbol}</button><button type="button" aria-label={`Delete ${symbol} from watchlist`} disabled={saving} onClick={() => void saveSymbols(symbols.filter((item) => item !== symbol))} className={`watchlist-delete ${swipingSymbol === symbol ? 'is-visible' : ''}`}><Trash2 className="h-4 w-4" /></button></div><div className="text-xs text-muted">{market?.label ?? 'Unknown instrument'} · {market?.provider ?? 'unavailable'}</div></td><td className="py-3 text-right tabular-nums">{quote ? formatMarketPrice(symbol, quote.price, 4) : quoteLoading ? 'Loading…' : '--'}</td><td className={`py-3 text-right tabular-nums ${quote?.change == null ? 'text-muted' : quote.change >= 0 ? 'text-success' : 'text-danger'}`}>{quote?.change == null ? '--' : `${quote.change >= 0 ? '+' : ''}${quote.change.toFixed(2)}%`}</td><td className="py-3 text-right text-muted">{market ? getMarketTypeLabel(market.marketType) : '—'}</td><td className="py-3 text-right"><div className="flex justify-end gap-2"><button type="button" onClick={() => window.dispatchEvent(new CustomEvent('qi:navigate-market', { detail: { symbol } }))} className="p-1 text-muted hover:text-primary" title={`Open ${symbol} chart`} aria-label={`Open ${symbol} chart`}><ExternalLink className="h-3.5 w-3.5" /></button><button type="button" disabled={saving} onClick={() => void saveSymbols(symbols.filter((item) => item !== symbol))} className="p-1 text-muted hover:text-danger disabled:opacity-50" title={`Remove ${symbol}`} aria-label={`Remove ${symbol}`}><Trash2 className="h-4 w-4" /></button></div></td></tr>; })}</tbody></table></div> : !error && <div className="text-xs text-muted text-center py-8">Your watchlist is empty. Add symbols to start tracking them.</div>}
          <div className="flex items-center justify-between mt-3"><span className="text-xs text-muted">Saved to your account</span><button type="button" onClick={() => void loadQuotes()} disabled={quoteLoading || symbols.length === 0} className="flex items-center gap-1 text-xs text-muted hover:text-text disabled:opacity-50"><RefreshCw className={`w-3 h-3 ${quoteLoading ? 'animate-spin' : ''}`} /> Refresh quotes</button></div>
      </section>
    </div>
  );
}
