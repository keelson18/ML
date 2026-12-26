import { forwardRef, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity, Sun, Moon, TrendingUp, TrendingDown,
  Bell, ChevronDown, Settings, ShieldCheck,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { type Candle, type Timeframe, type Signal, type MarketType } from '../lib/types';
import { selectClosedCandles } from '../lib/candle-clock';
import { getDataProvider } from '../lib/providers';
import { runAllStrategies } from '../lib/strategies/index';
import { isPerfOverlayEnabled, measureAsync } from '../lib/perf';
import PerfOverlay from './PerfOverlay';
import Sidebar from './Sidebar';
import MobileNavigation from './MobileNavigation';
import { getInitialSidebarTab, pathForSidebarTab, shouldOpenAdminWorkspaceOnInitialLoad, sidebarTabFromPath, type SidebarTab } from '../lib/routes';
import { formatMarketPrice, getDefaultMarketSymbol, getMarket, getMarketsByType, setDiscoveredMarkets, setMarketAvailability } from '../lib/markets';
import { Button } from './ui';



const AdminWorkspace = lazy(() => import('./AdminWorkspace'));
const ChartsPage = lazy(() => import('./pages/ChartsPage'));
const MultiTimeframeTerminal = lazy(() => import('./MultiTimeframeTerminal'));
const MarketsPage = lazy(() => import('./pages/MarketsPage'));
const SignalIntelligence = lazy(() => import('./pages/SignalIntelligence'));
const StrategyLab = lazy(() => import('./pages/StrategyLab'));
const BacktestingCenter = lazy(() => import('./pages/BacktestingCenter'));
const WatchlistsPage = lazy(() => import('./pages/WatchlistsPage'));
const NewsPage = lazy(() => import('./pages/NewsPage'));
const SettingsPage = lazy(() => import('./pages/SettingsPage'));
const AutonomousCommandCenter = lazy(() => import('./AutonomousCommandCenter'));


import KineticCoach from './KineticCoach';
import { fetchBinanceUsMarkets, fetchCanonicalMarketData, fetchMarketAvailability, requestBackendDecision, type BackendDecision } from '../lib/backend-api';
import { resolveAvatarUrl } from '../lib/avatar';
import { fetchNotifications, markNotificationRead, type InAppNotification } from '../api/notifications';
import { MULTI_TIMEFRAME_ANALYSIS_PANELS } from '../lib/terminal';
import SignOutButton from './SignOutButton';
import { MarketSymbolSelect, MarketTypeSelect, TimeframeButtons, TimeframeSelect } from './controls/MarketControls';

type MarketDataStatus = 'LIVE' | 'DELAYED' | 'END_OF_DAY' | 'HISTORICAL' | 'MARKET CLOSED' | 'OFFLINE';

export default function Dashboard() {
  const { user, profile, signOut, loading: authLoading } = useAuth();
  const { theme, toggle } = useTheme();
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>(() => getInitialSidebarTab(window.location.pathname, profile?.role));
  const initialWorkspaceResolvedUserIdRef = useRef<string | null>(null);
  const [marketType, setMarketType] = useState<MarketType>('crypto');
  const [symbol, setSymbol] = useState<string>(getDefaultMarketSymbol());
  const [availabilityRevision, setAvailabilityRevision] = useState(0);
  const [timeframe, setTimeframe] = useState<Timeframe>('4h');
  const [candles, setCandles] = useState<Candle[]>([]);
  const [decisionCandles, setDecisionCandles] = useState<Candle[]>([]);
  const [serverDecisionContext, setServerDecisionContext] = useState<{ symbol: string; timeframe: Timeframe; candleTime: number; decision: BackendDecision } | null>(null);
  const [serverDecisionError, setServerDecisionError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [dataError, setDataError] = useState<string | null>(null);
  const [dataStale, setDataStale] = useState(false);
  // Keep provider freshness metadata internal for decision safety; the UI shows a quiet update time instead.
  const [marketDataStatus, setMarketDataStatus] = useState<MarketDataStatus>('OFFLINE');
  const [lastUpdateAt, setLastUpdateAt] = useState<number | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [livePrice, setLivePrice] = useState<number | null>(null);
  const candlesRef = useRef<Candle[]>([]);
  const seriesRevisionRef = useRef(0);
  const [seriesRevision, setSeriesRevision] = useState(0);
  // Each cached series carries the backend timestamp used for its candle-closure checks.
  const candleCacheRef = useRef(new Map<string, { candles: Candle[]; fetchedAt: number }>());
  const notificationRef = useRef<HTMLDivElement>(null);
  const accountMenuRef = useRef<HTMLDivElement>(null);
  const [openHeaderPanel, setOpenHeaderPanel] = useState<'notifications' | 'account' | null>(null);

  // One handler for every market-type selector (header, mobile row, dashboard).
  const handleMarketTypeChange = useCallback((nextType: MarketType) => {
    setMarketType(nextType);
    const nextMarkets = getMarketsByType(nextType);
    if (nextMarkets.length && !nextMarkets.some((market) => market.symbol === symbol)) {
      setSymbol(nextMarkets[0].symbol);
    }
  }, [symbol]);

  useEffect(() => {
    if (!openHeaderPanel) return;
    const dismissOutside = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node) || notificationRef.current?.contains(target) || accountMenuRef.current?.contains(target)) return;
      setOpenHeaderPanel(null);
    };
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpenHeaderPanel(null);
    };
    document.addEventListener('pointerdown', dismissOutside);
    document.addEventListener('keydown', dismissOnEscape);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside);
      document.removeEventListener('keydown', dismissOnEscape);
    };
  }, [openHeaderPanel]);

  useEffect(() => { setOpenHeaderPanel(null); }, [user?.id]);

  const isAdmin = profile?.role === 'admin';
  const inAdminWorkspace = sidebarTab === 'admin' || sidebarTab === 'ai-learning';
  const perfOverlayEnabled = isPerfOverlayEnabled(window.location.search, isAdmin, import.meta.env.DEV);
  const navigateToTab = (tab: SidebarTab, replace = false) => {
    const nextTab = (tab === 'admin' || tab === 'ai-learning' || tab === 'backtesting') && !isAdmin ? 'dashboard' : tab;
    const path = pathForSidebarTab(nextTab);
    if (window.location.pathname !== path) {
      window.history[replace ? 'replaceState' : 'pushState']({}, '', path);
    }
    setSidebarTab(nextTab);
  };

  // Resolve the initial workspace only after auth has restored the real profile.
  // This avoids rendering an admin's trading dashboard just because profile was
  // still null during the first render, while still allowing an intentional switch
  // from Admin Control Centre into the Trading Workspace for the rest of the session.
  useEffect(() => {
    if (!user) {
      initialWorkspaceResolvedUserIdRef.current = null;
      return;
    }
    if (authLoading || !profile || initialWorkspaceResolvedUserIdRef.current === user.id) return;
    initialWorkspaceResolvedUserIdRef.current = user.id;
    if (shouldOpenAdminWorkspaceOnInitialLoad(window.location.pathname, profile.role)) {
      window.history.replaceState({}, '', pathForSidebarTab('admin'));
      setSidebarTab('admin');
      return;
    }
    const requestedTab = sidebarTabFromPath(window.location.pathname);
    if ((requestedTab === 'admin' || requestedTab === 'ai-learning' || requestedTab === 'backtesting') && profile.role !== 'admin') {
      window.history.replaceState({}, '', pathForSidebarTab('dashboard'));
      setSidebarTab('dashboard');
    }
  }, [authLoading, user, profile]);

  useEffect(() => {
    const handlePopState = () => {
      const requestedTab = sidebarTabFromPath(window.location.pathname);
      if ((requestedTab === 'admin' || requestedTab === 'ai-learning' || requestedTab === 'backtesting') && !isAdmin) {
        window.history.replaceState({}, '', pathForSidebarTab('dashboard'));
        setSidebarTab('dashboard');
        return;
      }
      setSidebarTab(requestedTab);
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [isAdmin]);

  // Let market lists open the selected symbol in Charts.
  useEffect(() => {
    const openMarketChart = (event: Event) => {
      const requestedSymbol = (event as CustomEvent<{ symbol?: unknown }>).detail?.symbol;
      if (typeof requestedSymbol !== 'string') return;
      const market = getMarket(requestedSymbol);
      if (!market) return;
      setSymbol(requestedSymbol);
      setMarketType(market.marketType);
      const path = pathForSidebarTab('charts');
      if (window.location.pathname !== path) window.history.pushState({}, '', path);
      setSidebarTab('charts');
    };
    window.addEventListener('qi:navigate-market', openMarketChart);
    return () => window.removeEventListener('qi:navigate-market', openMarketChart);
  }, []);

  const availableMarkets = useMemo(() => {
    void availabilityRevision;
    return getMarketsByType(marketType);
  }, [marketType, availabilityRevision]);
  const dataProvider = useMemo(() => getDataProvider(symbol), [symbol]);
  const serverDecision = serverDecisionContext?.symbol === symbol && serverDecisionContext.timeframe === timeframe && serverDecisionContext.candleTime === decisionCandles.at(-1)?.time
    ? serverDecisionContext.decision : null;

  const advanceSeriesRevision = () => {
    seriesRevisionRef.current += 1;
    setSeriesRevision(seriesRevisionRef.current);
  };

  useEffect(() => { candlesRef.current = candles; }, [candles]);

  useEffect(() => {
    if (!user || inAdminWorkspace) return;
    let active = true;
    void Promise.allSettled([fetchMarketAvailability(), fetchBinanceUsMarkets()]).then(([availabilityResult, discoveryResult]) => {
      if (!active) return;
      const records = availabilityResult.status === 'fulfilled' ? availabilityResult.value : [];
      if (discoveryResult.status === 'fulfilled') setDiscoveredMarkets(discoveryResult.value);
      setMarketAvailability(records);
      setAvailabilityRevision((revision) => revision + 1);
      setSymbol((current) => !getMarket(current)
        || records.find((record) => record.symbol === current)?.status === 'unavailable'
        ? getMarketsByType(marketType)[0]?.symbol ?? current
        : current);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [user, marketType, sidebarTab]);

  // Load historical candles + subscribe to live kline stream
  useEffect(() => {
    if (authLoading || !user || inAdminWorkspace) return;
    let disposed = false;
    const cacheKey = `${symbol}:${timeframe}`;
    const cached = candleCacheRef.current.get(cacheKey);
    const cachedCandles = cached?.candles ?? [];
    advanceSeriesRevision();
    setLoading(true);
    candlesRef.current = cachedCandles;
    setCandles(cachedCandles);
    setDecisionCandles(cached ? selectClosedCandles(cachedCandles, timeframe, cached.fetchedAt) : []);
    setLivePrice(cachedCandles.at(-1)?.close ?? null);
    setDataError(null);
    setDataStale(false);
    setMarketDataStatus('OFFLINE');
    setLastUpdateAt(null);

    (async () => {
      try {
        const data = await measureAsync('candles.fetch', () => fetchCanonicalMarketData(symbol, timeframe, 1000));
        if (disposed) return;
        setDataStale(data.stale);
        setMarketDataStatus(data.marketDataStatus);
        setLastUpdateAt(data.lastUpdateAt);
        const merged = [...new Map([...data.candles, ...candlesRef.current].map((candle) => [candle.time, candle])).values()].sort((a, b) => a.time - b.time);
        candlesRef.current = merged;
        candleCacheRef.current.set(cacheKey, { candles: merged, fetchedAt: data.fetchedAt });
        setCandles(merged);
        setDecisionCandles(selectClosedCandles(merged, timeframe, data.fetchedAt));
        advanceSeriesRevision();
        setLivePrice(merged.length ? merged[merged.length - 1].close : null);
      } catch (error) {
        if (!disposed) {
          setMarketDataStatus('OFFLINE');
          setDataError(error instanceof Error ? error.message : 'Market data could not be loaded.');
        }
      } finally {
        if (!disposed) setLoading(false);
      }
    })();

    let frame: number | null = null;
    let closedTime: number | null = null;
    let latestPrice: number | null = null;
    const flush = () => {
      frame = null;
      const arr = candlesRef.current;
      setCandles(arr);
      // A provider stream tick does not prove the canonical REST series recovered.
      // Keep the fetch error until a successful canonical request clears it.
      const serverNow = candleCacheRef.current.get(cacheKey)?.fetchedAt ?? null;
      if (closedTime !== null && serverNow !== null) {
        const time = closedTime;
        const nowMs = serverNow;
        closedTime = null;
        advanceSeriesRevision();
        setDecisionCandles((previous) => {
          if (previous.at(-1) && previous[previous.length - 1].time > time) return previous;
          return selectClosedCandles(arr.filter((item) => item.time <= time), timeframe, nowMs);
        });
      }
      if (latestPrice !== null) setLivePrice(latestPrice);
    };
    const unsub = dataProvider.subscribeKlines(symbol, timeframe, (candle, closed) => {
      const arr = [...candlesRef.current];
      const last = arr[arr.length - 1];
      if (last && last.time === candle.time) arr[arr.length - 1] = candle;
      else if (!last || candle.time > last.time) arr.push(candle);
      if (arr.length > 1500) arr.shift();
      candlesRef.current = arr;
      const cachedSeries = candleCacheRef.current.get(cacheKey);
      if (cachedSeries) candleCacheRef.current.set(cacheKey, { candles: arr, fetchedAt: cachedSeries.fetchedAt });
      latestPrice = candle.close;
      if (closed) closedTime = candle.time;
      if (frame === null) frame = window.requestAnimationFrame(flush);
    }, (status, _detail, serverStatus, serverLastUpdateAt) => {
      // Prefer the backend's market state and timestamp; stream mode alone does not prove a fresh tick.
      if (serverStatus) setMarketDataStatus(serverStatus);
      else if (status === 'reconnecting' || status === 'closed') setMarketDataStatus((current) => current === 'MARKET CLOSED' ? current : 'OFFLINE');
      if (serverLastUpdateAt !== undefined) {
        setLastUpdateAt(serverLastUpdateAt);
        if (serverLastUpdateAt !== null) {
          const cached = candleCacheRef.current.get(cacheKey);
          if (cached && serverLastUpdateAt > cached.fetchedAt) candleCacheRef.current.set(cacheKey, { ...cached, fetchedAt: serverLastUpdateAt });
        }
      }
    });

    return () => {
      disposed = true;
      unsub();
      if (frame !== null) window.cancelAnimationFrame(frame);
    };
  }, [dataProvider, symbol, timeframe, reloadKey, sidebarTab, authLoading, user?.id]);

  useEffect(() => {
    let cancelled = false;
    if (inAdminWorkspace) {
      setServerDecisionContext(null);
      setServerDecisionError(null);
      return () => { cancelled = true; };
    }
    setServerDecisionContext(null);
    setServerDecisionError(null);
    if (loading || decisionCandles.length < 60) return () => { cancelled = true; };
    const revision = seriesRevision;
    Promise.all((['1h', '4h', '1d'] as const).map(async (htf) => {
      const series = await dataProvider.fetchKlines(symbol, htf, 240).catch(() => []);
      return [htf, selectClosedCandles(series, htf, Date.now())] as const;
    }))
      .then((entries) => requestBackendDecision(symbol, timeframe, decisionCandles.slice(-1000), revision, Object.fromEntries(entries.filter(([, series]) => series.length >= 50))))
      .then((decision) => { if (!cancelled && revision === seriesRevisionRef.current) { setServerDecisionContext(decision ? { symbol, timeframe, candleTime: decision.candleTime ?? decisionCandles.at(-1)!.time, decision } : null); setServerDecisionError(decision ? null : 'Decision service returned no result.'); } })
      .catch((error) => { if (!cancelled) { setServerDecisionContext(null); setServerDecisionError(error instanceof Error ? error.message : 'Decision analysis failed.'); } });
    return () => { cancelled = true; };
  }, [decisionCandles, symbol, timeframe, loading, seriesRevision, dataProvider, sidebarTab, user?.id]);

  const signals = useMemo(() => {
    if (decisionCandles.length < 60) return [] as Signal[];
    const sigs = runAllStrategies(decisionCandles, timeframe);
    return sigs;
  }, [decisionCandles, timeframe]);

  const priceChange = useMemo(() => {
    if (candles.length < 2) return null;
    const first = candles[Math.max(0, candles.length - 24)].close;
    const last = candles[candles.length - 1].close;
    return ((last - first) / first) * 100;
  }, [candles]);

  const lastUpdateLabel = lastUpdateAt ? new Date(lastUpdateAt).toLocaleString() : 'not available';
  const showGlobalMarketControls = ['ai-analysis', 'strategies'].includes(sidebarTab);

  const renderContent = () => {
    if (sidebarTab === 'settings') return <SettingsPage key={user?.id ?? 'anonymous'} />;

    if (sidebarTab === 'markets') return <MarketsPage />;
    if (sidebarTab === 'charts') return <ChartsPage symbol={symbol} marketType={marketType} timeframe={timeframe} markets={availableMarkets} theme={theme} candles={candles} loading={loading} error={dataError} lastUpdateAt={lastUpdateAt} onMarketTypeChange={handleMarketTypeChange} onSymbolChange={setSymbol} onTimeframeChange={setTimeframe} onRetry={() => setReloadKey((key) => key + 1)} />;
    if (sidebarTab === 'ai-analysis') return <SignalIntelligence symbol={symbol} timeframe={timeframe} decision={serverDecision} onOpenChart={(nextSymbol, nextTimeframe) => { setSymbol(nextSymbol); setTimeframe(nextTimeframe); navigateToTab('terminal'); }} />;
    if (sidebarTab === 'strategies') return <StrategyLab signals={signals} candles={decisionCandles} timeframe={timeframe} dataVerified={!dataStale && !dataError && marketDataStatus !== 'OFFLINE'} />;
    if (sidebarTab === 'backtesting') return <BacktestingCenter candles={decisionCandles} timeframe={timeframe} symbol={symbol} theme={theme} marketLoading={loading} marketError={dataError} onRetryMarketData={() => setReloadKey((key) => key + 1)} />;
    if (sidebarTab === 'watchlists') return <WatchlistsPage key={user?.id ?? 'local'} userId={user?.id} />;
    if (sidebarTab === 'news') return <NewsPage />;

    if (sidebarTab === 'terminal') {
      return (
        <div className="p-4 lg:p-6">
          <div className="flex flex-wrap items-center gap-3 mb-4">
            <MarketSymbolSelect ariaLabel="Trading terminal symbol" value={symbol} onChange={setSymbol} markets={availableMarkets}
              className="px-3.5 py-2 rounded-lg bg-surface border border-border text-text focus:outline-none focus:border-primary/40 text-sm font-medium" />
            <div className="flex items-center gap-1 rounded-lg bg-surface border border-border p-1" role="group" aria-label="Jump to terminal timeframe">
              {/* Resolve the panel by its current timeframe because panel selections can change. */}
              {MULTI_TIMEFRAME_ANALYSIS_PANELS.map(({ timeframe: frame, label }) => <button key={frame} type="button" onClick={() => document.querySelector<HTMLElement>(`[data-timeframe="${frame}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })} aria-label={`Show ${label} chart`} className="rounded px-2 py-1 text-xs font-medium text-muted hover:bg-bg hover:text-text">{label}</button>)}
            </div>
            <span className="text-lg font-semibold tabular-nums ml-auto text-text flex items-center gap-2">{formatMarketPrice(symbol, livePrice)}</span>
          </div>
          <div className="terminal-chart-frame bg-surface border border-border rounded-xl overflow-hidden relative">
          <MultiTimeframeTerminal symbol={symbol} theme={theme} />
          </div>
        </div>
      );
    }

    return (
      <div className="dashboard-page px-4 lg:px-6 py-4 lg:py-5">
        <div className="dashboard-heading">
          <div className="dashboard-title">
            <span className="dashboard-eyebrow"><Activity className="w-3.5 h-3.5" /> Market overview</span>
            <h1>Dashboard</h1>
            <p>Market context, strategy analysis, and signal confidence.</p>
          </div>
          <div className="dashboard-market-price">
            <span className="dashboard-price-label">{symbol} <span>·</span> {timeframe}</span>
            <strong>{formatMarketPrice(symbol, livePrice)}</strong>
            <span className="dashboard-price-state" title={`Last update: ${lastUpdateLabel}`}>Updated {lastUpdateLabel}</span>
            <div className="dashboard-price-change">
              {priceChange !== null && <span className={priceChange >= 0 ? 'is-positive' : 'is-negative'}>
                {priceChange >= 0 ? <TrendingUp className="w-3.5 h-3.5" /> : <TrendingDown className="w-3.5 h-3.5" />}
                {Math.abs(priceChange).toFixed(2)}%
              </span>}
              <small>24-bar change</small>
            </div>
          </div>
        </div>

        <div className="dashboard-controls">
          <div className="dashboard-market-filters">
            <MarketTypeSelect ariaLabel="Market type" value={marketType} onChange={handleMarketTypeChange} showIcon className="dashboard-select" />

            <MarketSymbolSelect ariaLabel="Market symbol" value={symbol} onChange={setSymbol} markets={availableMarkets} className="dashboard-select" />
          </div>

          <TimeframeButtons value={timeframe} onChange={setTimeframe} />
        </div>

        {dataError && (
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning" role="alert">
            <span>Market data unavailable: {dataError}{candles.length > 0 && ' Showing the last available candles.'}</span>
            <button type="button" onClick={() => setReloadKey((key) => key + 1)} className="rounded border border-warning/40 px-2 py-1 font-medium hover:bg-warning/10">Retry</button>
          </div>
        )}
        <AutonomousCommandCenter symbol={symbol} timeframe={timeframe} candles={candles} candlesStale={Boolean((dataError || dataStale || marketDataStatus === 'OFFLINE') && candles.length)} priceIsLive={marketDataStatus === 'LIVE' && !dataError && !dataStale} serverDecision={serverDecision} serverDecisionError={serverDecisionError} markets={availableMarkets} theme={theme} livePrice={livePrice} loading={loading} />
      </div>
    );
  };

  if (inAdminWorkspace && isAdmin) {
    return (
      <Suspense fallback={<div className="min-h-screen flex items-center justify-center bg-bg text-sm text-muted" role="status">Loading administration workspace…</div>}>
        <AdminWorkspace
          key={sidebarTab}
          theme={theme}
          onToggleTheme={toggle}
          onExitAdmin={() => navigateToTab('dashboard')}
          onSignOut={() => { void signOut(); }}
          initialTab={sidebarTab === 'ai-learning' ? 'ai-learning' : 'health'}
        />
      </Suspense>
    );
  }

  return (
    <div className="app-workspace h-full flex bg-bg text-text">
      <Sidebar
        activeTab={sidebarTab}
        onTabChange={navigateToTab}
        isAdmin={isAdmin}
      />

      <div className="flex-1 flex flex-col min-w-0">
        {/* Header */}
        <header className="app-header h-14 border-b border-border bg-surface/80 backdrop-blur-md flex items-center justify-between px-4 lg:px-6 shrink-0">
          <div className="app-header-brand">
            <div className="app-header-mark"><img src="/logo.png" alt="" /></div>
            <span className="app-header-wordmark">Quantum <small>INTELLIGENCE</small></span>
          </div>
          {showGlobalMarketControls && <div className="hidden md:flex min-w-0 flex-1 items-center justify-center gap-2 px-3">
            <label className="sr-only" htmlFor="global-market-type">Market type</label>
            <MarketTypeSelect id="global-market-type" ariaLabel="Market type" value={marketType} onChange={handleMarketTypeChange} className="min-w-0 max-w-40 truncate rounded-lg border border-border bg-bg px-2 py-1.5 text-xs text-text" />
            <label className="sr-only" htmlFor="global-market-symbol">Market symbol</label>
            <MarketSymbolSelect id="global-market-symbol" ariaLabel="Market symbol" value={symbol} onChange={setSymbol} markets={availableMarkets} className="min-w-0 max-w-44 truncate rounded-lg border border-border bg-bg px-2 py-1.5 text-xs text-text" />
            <label className="sr-only" htmlFor="global-timeframe">Analysis timeframe</label>
            <TimeframeSelect id="global-timeframe" ariaLabel="Analysis timeframe" value={timeframe} onChange={setTimeframe} className="w-20" />
          </div>}
          <div className="app-header-actions">
            <Button variant="ghost" size="icon" onClick={toggle} aria-label="Toggle theme" className="app-header-icon-button !h-8 !w-8 !min-h-8 rounded-lg p-2 text-muted hover:bg-bg hover:text-text" title="Toggle theme">
              {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </Button>
            <NotificationBell key={`notifications-${user?.id ?? 'anonymous'}`} ref={notificationRef} open={openHeaderPanel === 'notifications'} onToggle={() => setOpenHeaderPanel((current) => current === 'notifications' ? null : 'notifications')} userId={user?.id} onOpenNews={() => { setOpenHeaderPanel(null); navigateToTab('news'); }} />
            <AvatarMenu key={`account-${user?.id ?? 'anonymous'}`} ref={accountMenuRef} open={openHeaderPanel === 'account'} onToggle={() => setOpenHeaderPanel((current) => current === 'account' ? null : 'account')} email={user?.email ?? ''} displayName={profile?.displayName} avatarPath={profile?.avatarUrl} role={profile?.role ?? 'user'} onSettings={() => { setOpenHeaderPanel(null); navigateToTab('settings'); }} onSignOut={() => { setOpenHeaderPanel(null); void signOut(); }} />
          </div>
        </header>

        <main className="app-main flex-1 overflow-y-auto">
          {showGlobalMarketControls && <div className="mobile-market-row flex md:hidden items-center gap-1.5 border-b border-border bg-surface px-2 py-2">
            <label className="sr-only" htmlFor="mobile-market-type">Market type</label>
            <MarketTypeSelect id="mobile-market-type" ariaLabel="Market type" value={marketType} onChange={handleMarketTypeChange} className="min-w-0 flex-1 rounded-lg border border-border bg-bg px-2 py-1.5 text-xs text-text" />
            <label className="sr-only" htmlFor="mobile-market-symbol">Market symbol</label>
            <MarketSymbolSelect id="mobile-market-symbol" ariaLabel="Market symbol" value={symbol} onChange={setSymbol} markets={availableMarkets} className="min-w-0 flex-1 rounded-lg border border-border bg-bg px-2 py-1.5 text-xs text-text" />
            <label className="sr-only" htmlFor="mobile-timeframe">Analysis timeframe</label>
            <TimeframeSelect id="mobile-timeframe" ariaLabel="Analysis timeframe" value={timeframe} onChange={setTimeframe} className="w-16" />
          </div>}
          <Suspense fallback={<div className="flex min-h-40 items-center justify-center p-6 text-sm text-muted" role="status">Loading workspace…</div>}>
            {renderContent()}
          </Suspense>
          {perfOverlayEnabled && <PerfOverlay candleCount={candles.length} />}
        </main>
      </div>
      <MobileNavigation activeTab={sidebarTab} isAdmin={isAdmin} onNavigate={navigateToTab} onSignOut={() => void signOut()} />
      {user && <KineticCoach symbol={symbol} timeframe={timeframe} decision={serverDecision} />}
    </div>
  );
}

// ---- Sub-components ----

const NotificationBell = forwardRef<HTMLDivElement, { open: boolean; onToggle: () => void; userId?: string; onOpenNews: () => void }>(function NotificationBell({ open, onToggle, userId, onOpenNews }, ref) {
  const [notifications, setNotifications] = useState<InAppNotification[]>([]);
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    setNotifications([]);
    setError(false);
    if (!userId) return () => { active = false; };
    const refresh = () => {
      void fetchNotifications(userId).then((items) => { if (active) { setNotifications(items); setError(false); } }).catch(() => { if (active) setError(true); });
    };
    refresh();
    const timer = window.setInterval(refresh, 30_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [userId]);
  const openNews = async (notification: InAppNotification) => {
    if (userId && !notification.read_at) {
      try {
        await markNotificationRead(userId, notification.id);
        setNotifications((items) => items.map((item) => item.id === notification.id ? { ...item, read_at: new Date().toISOString() } : item));
      } catch { setError(true); }
    }
    onOpenNews();
  };
  return <div ref={ref} className="relative">
    <button type="button" aria-label={`Notifications${notifications.some((item) => !item.read_at) ? `, ${notifications.filter((item) => !item.read_at).length} unread` : ''}`} aria-expanded={open} onClick={onToggle} className="relative rounded-lg p-2 text-muted hover:bg-bg hover:text-text">
      <Bell className="h-4 w-4" />
      {!!notifications.filter((item) => !item.read_at).length && <span className="absolute right-1 top-1 h-2 w-2 rounded-full bg-primary" />}
    </button>
    {open && <div className="absolute right-0 top-full z-50 mt-2 w-80 rounded-xl border border-border bg-surface p-2 shadow-xl"><div className="px-3 py-2 text-xs font-semibold">News updates</div>{error && <p role="alert" className="px-3 py-2 text-xs text-warning">Notifications are unavailable.</p>}{notifications.length ? <div className="max-h-80 overflow-y-auto">{notifications.map((item) => <button type="button" key={item.id} onClick={() => void openNews(item)} className={`block w-full rounded-lg px-3 py-2 text-left hover:bg-bg ${item.read_at ? 'text-muted' : 'text-text'}`}><span className="block text-xs font-medium">{item.title}</span>{item.body && <span className="mt-1 block text-xs text-muted">{item.body}</span>}<time className="mt-1 block text-xs text-muted">{new Date(item.created_at).toLocaleString()}</time></button>)}</div> : !error && <p className="px-3 py-4 text-xs text-muted">No news updates yet.</p>}</div>}
  </div>;
});
const AvatarMenu = forwardRef<HTMLDivElement, { open: boolean; onToggle: () => void; email: string; displayName?: string; avatarPath?: string; role: string; onSettings: () => void; onSignOut: () => void }>(function AvatarMenu({ open, onToggle, email, displayName, avatarPath, role, onSettings, onSignOut }, ref) {
  const [avatar, setAvatar] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    setAvatar(null);
    if (avatarPath) void resolveAvatarUrl(avatarPath).then((url) => { if (active) setAvatar(url); });
    return () => { active = false; };
  }, [avatarPath]);
  const initials = (displayName || email).split(/[\s@._-]+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase()).join('') || 'U';
  return <div ref={ref} className="relative">
    <button type="button" onClick={onToggle} aria-haspopup="menu" aria-expanded={open} aria-label="Open account menu" className="account-trigger flex items-center gap-2 rounded-full p-1.5 text-muted hover:bg-bg hover:text-text">
      {avatar ? <img src={avatar} alt="" className="account-trigger-avatar h-8 w-8 rounded-full object-cover" /> : <span className="account-trigger-avatar flex h-8 w-8 items-center justify-center rounded-full bg-primary/15 text-xs font-semibold text-primary">{initials}</span>}
      <span className="account-trigger-name hidden max-w-40 truncate text-xs font-medium sm:block">{displayName || email}</span>
      <ChevronDown className="account-trigger-chevron hidden h-3.5 w-3.5 sm:block" aria-hidden="true" />
    </button>
    {open && <div role="menu" aria-label="Account options" className="account-menu-panel absolute right-0 top-full z-50 mt-2 w-64 rounded-xl border border-border bg-surface p-2 shadow-xl">
      <div className="account-profile-card">
        <div className="account-profile-avatar">{avatar ? <img src={avatar} alt="" /> : initials}</div>
        <div className="account-profile-details"><strong>{displayName || 'Account details'}</strong><span>{email}</span><span className="account-role"><ShieldCheck aria-hidden="true" /> {role}</span></div>
      </div>
      <div className="account-menu-actions">
        <button type="button" role="menuitem" onClick={onSettings} className="account-menu-action"><Settings aria-hidden="true" /><span>Profile & settings</span><ChevronDown className="-rotate-90" aria-hidden="true" /></button>
        <SignOutButton onSignOut={onSignOut} variant="menu" />
      </div>
    </div>}
  </div>;
});
