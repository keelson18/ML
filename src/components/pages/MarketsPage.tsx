import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Activity, BarChart3, ExternalLink, RefreshCw } from 'lucide-react';
import type { MarketType } from '../../lib/types';
import { formatMarketPrice, getSupportedProductMarkets } from '../../lib/markets';
import { fetchCanonicalMarketData, fetchMarketOpportunities, type MarketOpportunity } from '../../lib/backend-api';
import { selectClosedCandles } from '../../lib/candle-clock';
import { Button, Input } from '../ui';

type Quote = { price: number; change: number | null };
const MARKET_TYPES: Array<{ value: MarketType; label: string }> = [
  { value: 'crypto', label: 'Crypto' },
  { value: 'commodity', label: 'Commodities' },
  { value: 'forex', label: 'Forex' },
  { value: 'index', label: 'Indices' },
  { value: 'stock', label: 'Stocks' },
];

export default function MarketsPage() {
  const [selectedType, setSelectedType] = useState<MarketType>('crypto');
  const [page, setPage] = useState(0);
  const [quotes, setQuotes] = useState<Record<string, Quote>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [opportunities, setOpportunities] = useState<MarketOpportunity[]>([]);
  const [opportunitiesLoading, setOpportunitiesLoading] = useState(false);
  const [opportunitiesError, setOpportunitiesError] = useState<string | null>(null);
  const requestId = useRef(0);
  const opportunityRequestId = useRef(0);
  const markets = useMemo(() => {
    const query = search.trim().toLowerCase();
    const instruments = getSupportedProductMarkets().filter((market) => market.marketType === selectedType);
    return query ? instruments.filter((market) => market.symbol.toLowerCase().includes(query) || market.label.toLowerCase().includes(query)) : instruments;
  }, [selectedType, search]);
  const pageSize = 12;
  const pageCount = Math.max(1, Math.ceil(markets.length / pageSize));
  const visibleMarkets = useMemo(() => markets.slice(page * pageSize, (page + 1) * pageSize), [markets, page]);

  const loadQuotes = useCallback(() => {
    const id = ++requestId.current;
    setLoading(true);
    setQuotes({});
    setError(null);
    Promise.all(visibleMarkets.map(async (market) => {
      try {
        const response = await fetchCanonicalMarketData(market.symbol, '1d', 3);
        if (response.stale) return { symbol: market.symbol, quote: null };
        const closed = selectClosedCandles(response.candles, '1d', response.fetchedAt);
        const latest = closed.at(-1);
        if (!latest) return { symbol: market.symbol, quote: null };
        const previous = closed.at(-2);
        return { symbol: market.symbol, quote: { price: latest.close, change: previous && previous.close > 0 ? ((latest.close - previous.close) / previous.close) * 100 : null } };
      } catch {
        return { symbol: market.symbol, quote: null };
      }
    })).then((results) => {
      if (requestId.current !== id) return;
      const usable = results.filter((result): result is typeof result & { quote: Quote } => result.quote !== null);
      setQuotes(Object.fromEntries(usable.map(({ symbol, quote }) => [symbol, quote])));
      if (usable.length !== results.length) setError(`${results.length - usable.length} quote(s) are unavailable from configured providers.`);
    }).finally(() => { if (requestId.current === id) setLoading(false); });
  }, [visibleMarkets]);

  const loadOpportunities = useCallback(() => {
    const id = ++opportunityRequestId.current;
    setOpportunitiesLoading(true);
    setOpportunitiesError(null);
    void fetchMarketOpportunities({ limit: 40 }).then((result) => {
      if (opportunityRequestId.current === id) setOpportunities(result.opportunities);
    }).catch((cause: unknown) => {
      if (opportunityRequestId.current === id) {
        setOpportunities([]);
        setOpportunitiesError(cause instanceof Error ? cause.message : 'Market opportunities are unavailable.');
      }
    }).finally(() => {
      if (opportunityRequestId.current === id) setOpportunitiesLoading(false);
    });
  }, []);

  useEffect(() => { void loadQuotes(); return () => { requestId.current += 1; }; }, [loadQuotes]);
  useEffect(() => { loadOpportunities(); return () => { opportunityRequestId.current += 1; }; }, [loadOpportunities]);
  useEffect(() => { if (page >= pageCount) setPage(0); }, [page, pageCount]);

  return <div className="page-frame space-y-6">
    <div className="page-heading"><div className="page-heading-copy"><div className="page-eyebrow"><BarChart3 className="w-3.5 h-3.5" /> Market overview</div><h1>Markets</h1><p>Browse configured instruments across crypto, commodities, forex, indices and stocks.</p></div><Button variant="ghost" size="icon" onClick={() => { loadQuotes(); loadOpportunities(); }} disabled={loading || opportunitiesLoading} className="h-9 w-9 min-h-0 rounded-lg p-2 text-muted hover:bg-surface disabled:opacity-50" aria-label="Refresh markets and opportunities"><RefreshCw className={`h-4 w-4 ${loading || opportunitiesLoading ? 'animate-spin' : ''}`} /></Button></div>

    <section className="space-y-3 rounded-xl border border-border bg-surface p-4" aria-label="Market-wide opportunity scanner">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div><div className="flex items-center gap-2"><Activity className="h-4 w-4 text-primary" /><h2 className="text-sm font-semibold">Opportunity scanner</h2></div><p className="mt-1 text-xs text-muted">Recent setups detected across all supported markets from verified closed-candle analysis.</p></div>
        <div className="flex items-center gap-2"><span className="text-xs text-muted">{opportunities.length} current</span><Button type="button" variant="outline" size="sm" onClick={loadOpportunities} disabled={opportunitiesLoading} className="min-h-8 rounded-lg border border-border bg-transparent px-2.5 text-xs">{opportunitiesLoading ? 'Scanning…' : 'Refresh scan'}</Button></div>
      </div>
      {opportunitiesError && <p role="alert" className="rounded-lg border border-warning/20 bg-warning/10 p-3 text-xs text-warning">{opportunitiesError}</p>}
      {opportunitiesLoading && opportunities.length === 0 ? <p className="py-4 text-xs text-muted">Loading detected opportunities…</p>
        : opportunities.length === 0 ? <p className="py-4 text-xs text-muted">No current opportunities have been detected. The scanner continues evaluating verified markets; it will not invent setups just to fill this list.</p>
        : <div className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3">
          {opportunities.slice(0, 12).map((item) => {
            const setup = item.opportunity;
            const actionConfirmed = setup.status === 'TRIGGERED';
            return <article key={item.id} className="min-w-0 rounded-lg border border-border bg-bg/50 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div><strong className="text-sm">{item.symbol}</strong><span className="ml-2 text-xs text-muted">{item.timeframe} · {item.assetClass}</span></div>
                <span className={`rounded-full border px-2 py-1 text-[10px] font-semibold ${actionConfirmed ? 'border-warning/40 text-warning' : 'border-border text-muted'}`}>{setup.status}</span>
              </div>
              <div className="mt-2 flex items-baseline justify-between gap-2"><span className={`text-base font-semibold ${setup.direction === 'BUY' ? 'text-success' : 'text-danger'}`}>{setup.direction}</span><span className="text-xs text-muted">{item.decision.action === 'NO_TRADE' ? 'Not an actionable signal' : `Decision: ${item.decision.action}`}</span></div>
              <div className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-xs sm:grid-cols-3">
                <div><p className="text-muted">Entry zone</p><strong className="tabular-nums">{formatMarketPrice(item.symbol, setup.entryZone.low, 5)} – {formatMarketPrice(item.symbol, setup.entryZone.high, 5)}</strong></div>
                <div><p className="text-muted">Protective stop</p><strong className="tabular-nums">{formatMarketPrice(item.symbol, setup.protectiveStop, 5)}</strong></div>
                <div><p className="text-muted">Target</p><strong className="tabular-nums">{setup.targets.map((target) => formatMarketPrice(item.symbol, target.price, 5)).join(' / ')}</strong></div>
                <div><p className="text-muted">Invalidation</p><strong className="tabular-nums">{formatMarketPrice(item.symbol, setup.thesisInvalidation, 5)}</strong></div>
                <div><p className="text-muted">Gross R:R</p><strong className="tabular-nums">{setup.grossRiskReward.toFixed(2)}R</strong></div>
                <div><p className="text-muted">Entry trigger</p><strong>{actionConfirmed ? 'Confirmed' : 'Waiting'}</strong></div>
              </div>
              {setup.blockers.length > 0 && <p className="mt-3 line-clamp-2 text-[11px] text-warning">{setup.blockers.join(' ')}</p>}
              <div className="mt-3 flex items-center justify-between gap-2 border-t border-border pt-2"><span className="min-w-0 truncate text-[10px] text-muted">{item.decision.strategy} · expires {new Date(item.expiresAt).toLocaleString()}</span><Button type="button" variant="ghost" size="sm" onClick={() => window.dispatchEvent(new CustomEvent('qi:navigate-market', { detail: { symbol: item.symbol } }))} className="min-h-7 shrink-0 px-2 text-xs text-primary hover:bg-primary/10">Open chart <ExternalLink className="ml-1 h-3 w-3" /></Button></div>
            </article>;
          })}
        </div>}
      <p className="text-[10px] text-muted">Research candidates only. WATCHING means the entry trigger has not confirmed. TRIGGERED does not override missing cost assumptions, confidence or risk gates. No orders are placed from this scanner.</p>
    </section>

    <div className="flex flex-wrap items-center gap-2">
      <div className="flex max-w-full gap-1 overflow-x-auto rounded-lg border border-border bg-surface p-1 w-fit">{MARKET_TYPES.map((type) => <Button key={type.value} type="button" variant="ghost" size="sm" onClick={() => { setSelectedType(type.value); setPage(0); }} className={`min-h-0 whitespace-nowrap rounded px-3 py-1.5 text-xs font-medium ${selectedType === type.value ? 'bg-primary text-black hover:bg-primary' : 'text-muted hover:bg-transparent hover:text-text'}`}>{type.label}</Button>)}</div>
      <label className="flex min-w-0 basis-full items-center gap-2 text-xs text-muted sm:min-w-56 sm:basis-auto sm:flex-1">Search<Input type="search" value={search} onChange={(event) => { setSearch(event.target.value); setPage(0); }} placeholder="Symbol or name" className="min-w-0 flex-1 rounded-lg border border-border bg-bg px-2 py-1.5 text-xs text-text shadow-none focus-visible:ring-0" /></label>
    </div>
    {error && <div role="alert" className="rounded-lg border border-warning/20 bg-warning/10 p-3 text-xs text-warning">{error}</div>}
    <div className="overflow-hidden rounded-xl border border-border bg-surface"><div className="flex items-center justify-between border-b border-border px-4 py-3 text-xs text-muted"><span>{markets.length} supported instruments · Page {page + 1} of {pageCount}</span><div className="flex gap-2"><Button type="button" variant="outline" size="sm" onClick={() => setPage((value) => Math.max(0, value - 1))} disabled={page === 0} className="min-h-0 rounded border border-border bg-transparent px-2 py-1 text-xs disabled:opacity-40">Previous</Button><Button type="button" variant="outline" size="sm" onClick={() => setPage((value) => Math.min(pageCount - 1, value + 1))} disabled={page >= pageCount - 1} className="min-h-0 rounded border border-border bg-transparent px-2 py-1 text-xs disabled:opacity-40">Next</Button></div></div><div className="overflow-x-auto"><table className="w-full text-xs"><thead><tr className="border-b border-border text-muted"><th className="px-4 py-3 text-left">Instrument</th><th className="px-4 py-3 text-right">Latest close</th><th className="px-4 py-3 text-right">1D</th><th className="px-4 py-3 text-left">Provider</th><th className="px-4 py-3 text-right">Chart</th></tr></thead><tbody>{visibleMarkets.map((market) => { const quote = quotes[market.symbol]; return <tr key={market.symbol} className="border-b border-border/50 hover:bg-bg/50"><td className="px-4 py-3"><strong>{market.symbol}</strong><div className="text-muted">{market.label} · {market.marketType}</div></td><td className="px-4 py-3 text-right tabular-nums">{quote ? formatMarketPrice(market.symbol, quote.price, 4) : '--'}</td><td className={`px-4 py-3 text-right tabular-nums ${quote && quote.change !== null ? quote.change >= 0 ? 'text-success' : 'text-danger' : 'text-muted'}`}>{quote ? quote.change === null ? 'n/a' : `${quote.change >= 0 ? '+' : ''}${quote.change.toFixed(2)}%` : '--'}</td><td className="px-4 py-3 text-muted">{market.provider}</td><td className="px-4 py-3 text-right"><Button variant="ghost" size="icon" onClick={() => window.dispatchEvent(new CustomEvent('qi:navigate-market', { detail: { symbol: market.symbol } }))} aria-label={`Open ${market.symbol} chart`} className="h-8 w-8 min-h-0 rounded p-1 text-muted hover:bg-transparent hover:text-primary"><ExternalLink className="h-4 w-4" /></Button></td></tr>; })}</tbody></table></div></div>
  </div>;
}
