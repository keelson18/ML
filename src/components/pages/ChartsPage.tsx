import { useMemo, useState } from 'react';
import { Activity, RefreshCw, Wifi, WifiOff } from 'lucide-react';
import type { Candle, Market, MarketType, Timeframe } from '../../lib/types';
import PriceChart from '../PriceChart';
import { movingAverageOverlay, type ChartOverlay } from '../price-chart-overlays';
import { resolveThemeColors } from '../price-chart-colors';
import { MarketSymbolSelect, MarketTypeSelect, TimeframeSelect } from '../controls/MarketControls';

type MarketDataStatus = 'LIVE' | 'DELAYED' | 'END_OF_DAY' | 'HISTORICAL' | 'MARKET CLOSED' | 'OFFLINE';

interface Props {
  symbol: string;
  marketType: MarketType;
  timeframe: Timeframe;
  markets: Pick<Market, 'symbol' | 'label'>[];
  theme: 'light' | 'dark';
  candles: Candle[];
  loading: boolean;
  error: string | null;
  stale: boolean;
  marketDataStatus: MarketDataStatus;
  lastUpdateAt: number | null;
  onMarketTypeChange: (marketType: MarketType) => void;
  onSymbolChange: (symbol: string) => void;
  onTimeframeChange: (timeframe: Timeframe) => void;
  onRetry: () => void;
}

export default function ChartsPage({
  symbol, marketType, timeframe, markets, theme, candles, loading, error,
  stale, marketDataStatus, lastUpdateAt, onMarketTypeChange, onSymbolChange,
  onTimeframeChange, onRetry,
}: Props) {
  const [showSma20, setShowSma20] = useState(true);
  const [showSma50, setShowSma50] = useState(false);
  const overlays = useMemo(() => {
    const colors = resolveThemeColors(theme);
    const result: ChartOverlay[] = [];
    if (showSma20) {
      const average = movingAverageOverlay(candles, 20, colors.primary);
      if (average) result.push(average);
    }
    if (showSma50) {
      const average = movingAverageOverlay(candles, 50, colors.success);
      if (average) result.push(average);
    }
    return result;
  }, [candles, theme, showSma20, showSma50]);

  const latest = candles.at(-1);
  const freshness = stale || error ? 'STALE / OFFLINE' : marketDataStatus;
  const updatedAt = lastUpdateAt ? new Date(lastUpdateAt).toLocaleString() : 'Not available';

  return (
    <section className="dashboard-page space-y-4 px-4 py-4 lg:px-6 lg:py-5" aria-labelledby="charts-page-title">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <span className="dashboard-eyebrow"><Activity className="h-3.5 w-3.5" /> Market workspace</span>
          <h1 id="charts-page-title" className="text-2xl font-semibold text-text">Charts</h1>
          <p className="mt-1 text-sm text-muted">Live chart view using the same canonical market feed as the trading workspace.</p>
        </div>
        <button type="button" onClick={onRetry}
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
        <span>Market data unavailable: {error}{candles.length > 0 ? ' Showing the last available candles.' : ''}</span>
        <button type="button" onClick={onRetry} className="rounded border border-warning/40 px-2 py-1 text-xs font-medium hover:bg-warning/10">Retry</button>
      </div>}

      <div className="flex flex-wrap items-center gap-4 rounded-xl border border-border bg-surface px-3 py-2.5">
        <span className="text-xs font-semibold text-muted">INDICATORS</span>
        <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-text">
          <input type="checkbox" checked={showSma20} onChange={(event) => setShowSma20(event.currentTarget.checked)} />
          SMA 20
        </label>
        <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-text">
          <input type="checkbox" checked={showSma50} onChange={(event) => setShowSma50(event.currentTarget.checked)} />
          SMA 50
        </label>
      </div>

      <div className="overflow-hidden rounded-xl border border-border bg-surface">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-3 py-3 sm:px-4">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-base font-semibold text-text">{symbol}</h2>
              <span className="rounded-md border border-border bg-bg px-2 py-0.5 text-xs text-muted">{timeframe}</span>
            </div>
            <p className="mt-1 text-xs text-muted">Canonical backend candles · live updates where the provider supports streaming</p>
          </div>
          <div className="flex items-center gap-2 text-xs text-muted">
            {stale || error || marketDataStatus === 'OFFLINE'
              ? <WifiOff className="h-4 w-4 text-warning" />
              : <Wifi className="h-4 w-4 text-success" />}
            <span>{freshness}</span>
          </div>
        </div>
        <div className="h-[min(68vh,680px)] min-h-[380px] p-2 sm:p-3">
          {candles.length > 0
            ? <PriceChart candles={candles} theme={theme} overlays={overlays} />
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
