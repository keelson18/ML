import { useEffect, useState } from 'react';
import { Activity, RefreshCw, Wifi, WifiOff } from 'lucide-react';
import type { Candle, Market, MarketType, Timeframe } from '../../lib/types';
import { fetchCanonicalMarketData, type MarketDataResponse } from '../../lib/backend-api';
import PriceChart from '../PriceChart';
import { MarketSymbolSelect, MarketTypeSelect, TimeframeSelect } from '../controls/MarketControls';

interface Props {
  symbol: string;
  marketType: MarketType;
  timeframe: Timeframe;
  markets: Pick<Market, 'symbol' | 'label'>[];
  theme: 'light' | 'dark';
  onMarketTypeChange: (marketType: MarketType) => void;
  onSymbolChange: (symbol: string) => void;
  onTimeframeChange: (timeframe: Timeframe) => void;
}

export default function ChartsPage({
  symbol, marketType, timeframe, markets, theme,
  onMarketTypeChange, onSymbolChange, onTimeframeChange,
}: Props) {
  const [candles, setCandles] = useState<Candle[]>([]);
  const [marketData, setMarketData] = useState<MarketDataResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setCandles([]);
    setMarketData(null);
    fetchCanonicalMarketData(symbol, timeframe, 1000)
      .then((response) => {
        if (cancelled) return;
        setMarketData(response);
        setCandles(response.candles);
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        setError(reason instanceof Error ? reason.message : 'Market data could not be loaded.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [symbol, timeframe, refreshKey]);

  const latest = candles.at(-1);
  const provider = marketData?.dataset.provider ?? 'unavailable';
  const source = marketData?.dataset.sourceInstrument ?? symbol;
  const freshness = marketData?.marketDataStatus ?? (loading ? 'LOADING' : 'OFFLINE');
  const updatedAt = marketData?.lastUpdateAt
    ? new Date(marketData.lastUpdateAt).toLocaleString()
    : marketData?.fetchedAt ? new Date(marketData.fetchedAt).toLocaleString() : 'Not available';

  return (
    <section className="dashboard-page space-y-4 px-4 py-4 lg:px-6 lg:py-5" aria-labelledby="charts-page-title">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <span className="dashboard-eyebrow"><Activity className="h-3.5 w-3.5" /> Market workspace</span>
          <h1 id="charts-page-title" className="text-2xl font-semibold text-text">Charts</h1>
          <p className="mt-1 text-sm text-muted">Explore verified market candles across supported instruments and timeframes.</p>
        </div>
        <button type="button" onClick={() => setRefreshKey((value) => value + 1)} disabled={loading}
          className="inline-flex items-center gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-sm font-medium text-text hover:border-primary/50 disabled:cursor-not-allowed disabled:opacity-50">
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> Refresh data
        </button>
      </header>

      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-surface p-3">
        <MarketTypeSelect ariaLabel="Chart market category" value={marketType} onChange={onMarketTypeChange} showIcon />
        <MarketSymbolSelect ariaLabel="Chart instrument" value={symbol} onChange={onSymbolChange} markets={markets} className="min-w-44 max-w-full rounded-lg border border-border bg-bg px-3 py-2 text-sm font-medium text-text" />
        <div className="ml-0 flex items-center gap-2 sm:ml-auto">
          <span className="text-xs text-muted">Timeframe</span>
          <TimeframeSelect ariaLabel="Chart timeframe" value={timeframe} onChange={onTimeframeChange} className="w-20" />
        </div>
      </div>

      {error && <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-sm text-warning">
        <span>Market data unavailable: {error}</span>
        <button type="button" onClick={() => setRefreshKey((value) => value + 1)} className="rounded border border-warning/40 px-2 py-1 text-xs font-medium hover:bg-warning/10">Retry</button>
      </div>}

      <div className="overflow-hidden rounded-xl border border-border bg-surface">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-3 py-3 sm:px-4">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-base font-semibold text-text">{symbol}</h2>
              <span className="rounded-md border border-border bg-bg px-2 py-0.5 text-xs text-muted">{timeframe}</span>
            </div>
            <p className="mt-1 text-xs text-muted">{provider} · {source}</p>
          </div>
          <div className="flex items-center gap-2 text-xs text-muted">
            {marketData?.stale || marketData?.marketDataStatus === 'OFFLINE' || !marketData ? <WifiOff className="h-4 w-4 text-warning" /> : <Wifi className="h-4 w-4 text-success" />}
            <span>{marketData?.stale ? 'STALE DATA' : freshness}</span>
          </div>
        </div>
        <div className="h-[min(68vh,680px)] min-h-[380px] p-2 sm:p-3">
          {candles.length > 0
            ? <PriceChart candles={candles} theme={theme} />
            : <div className="flex h-full items-center justify-center text-sm text-muted" role="status">
                {loading ? 'Loading canonical market candles…' : error ? 'Chart data could not be loaded.' : 'No candles are available for this instrument and timeframe.'}
              </div>}
        </div>
        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-3 py-2 text-xs text-muted sm:px-4">
          <span>{candles.length.toLocaleString()} candles · Last close {latest ? latest.close : '—'}</span>
          <span>Last provider update: {updatedAt}</span>
        </footer>
      </div>
    </section>
  );
}
