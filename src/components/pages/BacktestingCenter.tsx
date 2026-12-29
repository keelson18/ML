// Server-backed tester layout; unsupported test modes are not shown as runnable controls.
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Download, History, Loader2, Play } from 'lucide-react';
import type { DataGridProps, GridColDef } from '@mui/x-data-grid';
import type { Candle, MarketType } from '../../lib/types';
import { ALL_MARKET_TYPES, getTrackedMarkets, getMarketTypeLabel, isSupportedProductMarket } from '../../lib/markets';
import PriceChart from '../PriceChart';
import type { ChartOverlay } from '../price-chart-overlays';
import BacktestGraph from './BacktestGraph';
import { backtestVerdict, buildBacktestReport, safeBacktestCsvCell } from './backtest-report';
import { buildRobustnessSummary, summarizeSavedRun } from './backtest-robustness';
import { runCostSensitivity, runSingleWalkForward, type CostSensitivityResult, type WalkForwardResult } from './backtest-walk-forward';
import {
  cancelBacktestRun, createBacktestRun, fetchBacktestRun, fetchBacktestRuns, fetchBacktestSettings,
  type BacktestRequest, type BacktestResult, type BacktestRun, type BacktestSettings, type BacktestTrade,
} from '../../lib/backend-api';
import { Button } from '../ui';
import PopupSelect from '../controls/PopupSelect';

const DataGrid = lazy(() => import('@mui/x-data-grid').then(({ DataGrid: Grid }) => ({
  default: (props: DataGridProps<TradeGridRow>) => <Grid {...props} />,
})));

interface Props {
  candles: Candle[]; timeframe: string; symbol: string; theme: 'light' | 'dark'; marketLoading: boolean;
  marketError: string | null; onRetryMarketData: () => void;
}
type TesterTab = 'Settings' | 'Inputs' | 'Results' | 'Graph' | 'Trades' | 'Journal' | 'Robustness' | 'Saved Runs';
type JournalEntry = { time: string; message: string };
type TradeFilter = 'all' | 'winners' | 'losers';
type TradeGridRow = BacktestTrade & { entryReasonLabel: string; sideLabel: string; mfeMaeLabel: string };
const tabs: TesterTab[] = ['Settings', 'Inputs', 'Results', 'Graph', 'Trades', 'Journal', 'Robustness', 'Saved Runs'];
const markets = getTrackedMarkets().filter((market) => isSupportedProductMarket(market));

function dateString(date: Date): string { return date.toISOString().slice(0, 10); }
function defaultDateRange(): { start: string; end: string } {
  const end = new Date(Date.now() - 86_400_000); const start = new Date(end.getTime() - 89 * 86_400_000);
  return { start: dateString(start), end: dateString(end) };
}
function requestDates(start: string, end: string): { start: string; end: string } {
  const from = new Date(`${start}T00:00:00.000Z`);
  const to = new Date(new Date(`${end}T00:00:00.000Z`).getTime() + 86_400_000);
  return { start: from.toISOString(), end: to.toISOString() };
}
function signature(request: BacktestRequest): string { return JSON.stringify(request); }
function money(value: number | null | undefined): string { return value === null || value === undefined || !Number.isFinite(value) ? 'N/A' : `$${value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`; }
function percent(value: number | null | undefined): string { return value === null || value === undefined || !Number.isFinite(value) ? 'N/A' : `${(value * 100).toFixed(2)}%`; }
function errorLabel(code: string | null): string {
  if (code === 'insufficient_history') return 'The selected dates do not provide enough closed bars for strategy warmup.';
  if (code === 'data_unavailable') return 'The configured provider did not return complete data for the selected range.';
  if (code === 'worker_timeout') return 'The replay exceeded its server time limit.';
  if (code === 'spread_assumption_missing') return 'No spread assumption is configured for this instrument. Set its full bid/ask width in SPREAD_VALUES_JSON or SPREAD_RATES_JSON before backtesting.';
  return 'The replay could not be completed. Check the journal and try a smaller date range.';
}

export default function BacktestingCenter({ candles, timeframe, symbol: initialSymbol, theme, marketLoading, marketError }: Props) {
  const initialRange = useMemo(defaultDateRange, []);
  const [tab, setTab] = useState<TesterTab>('Settings');
  const [selectedSymbol, setSelectedSymbol] = useState(initialSymbol);
  const [startDate, setStartDate] = useState(initialRange.start);
  const [endDate, setEndDate] = useState(initialRange.end);
  const [settings, setSettings] = useState<BacktestSettings | null>(null);
  const [initialEquity, setInitialEquity] = useState('100000');
  const [riskPercent, setRiskPercent] = useState('0.5');
  const [feePercent, setFeePercent] = useState('0.1');
  const [slippagePercent, setSlippagePercent] = useState('0.05');
  const [stopAtrMultiple, setStopAtrMultiple] = useState('1');
  const [targetR, setTargetR] = useState('2');
  const [trailingStopEnabled, setTrailingStopEnabled] = useState(true);
  const [timeStopBars, setTimeStopBars] = useState('96');
  const [preset, setPreset] = useState<'Quick' | 'Realistic' | 'Stress'>('Realistic');
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [runId, setRunId] = useState<string | null>(null);
  const [run, setRun] = useState<BacktestRun | null>(null);
  const [savedRuns, setSavedRuns] = useState<BacktestRun[]>([]);
  const [savedRunsError, setSavedRunsError] = useState<string | null>(null);
  const [walkForward, setWalkForward] = useState<WalkForwardResult | null>(null);
  const [walkForwardBusy, setWalkForwardBusy] = useState(false);
  const [walkForwardStage, setWalkForwardStage] = useState('');
  const [walkForwardError, setWalkForwardError] = useState<string | null>(null);
  const [costSensitivity, setCostSensitivity] = useState<CostSensitivityResult[] | null>(null);
  const [costSensitivityBusy, setCostSensitivityBusy] = useState(false);
  const [costSensitivityStage, setCostSensitivityStage] = useState('');
  const [costSensitivityError, setCostSensitivityError] = useState<string | null>(null);
  const [result, setResult] = useState<BacktestResult | null>(null);
  const [resultSignature, setResultSignature] = useState<string | null>(null);
  const [journal, setJournal] = useState<JournalEntry[]>([]);
  const [selectedTradeId, setSelectedTradeId] = useState<string | null>(null);
  const [tradeFilter, setTradeFilter] = useState<TradeFilter>('all');
  const [sideFilter, setSideFilter] = useState<'all' | 'long'>('all');
  const [exitFilter, setExitFilter] = useState('all');
  const progressBucket = useRef(0);
  const stopRobustnessRun = useRef(false);

  // Defaults come from the server's active trader configuration for the selected instrument.
  useEffect(() => {
    let active = true;
    setSettings(null); setSettingsError(null);
    void fetchBacktestSettings(selectedSymbol).then((defaults) => {
      if (!active) return;
      setSettings(defaults); setInitialEquity(String(defaults.initialEquity)); setRiskPercent(String(defaults.riskPercent));
      setFeePercent(String(defaults.feeRate * 100)); setSlippagePercent(String(defaults.slippageRate * 100));
      setTimeStopBars(String(defaults.timeStopBars)); setTargetR(String(defaults.minTargetR));
    }).catch((error: unknown) => {
      if (active) setSettingsError(error instanceof Error ? error.message : 'Backtest settings are unavailable.');
    });
    return () => { active = false; };
  }, [selectedSymbol]);

  // Never enable a run with defaults fetched for the symbol that was selected previously.
  const activeSettings = settings?.symbol === selectedSymbol ? settings : null;
  const numeric = [Number(initialEquity), Number(riskPercent), Number(feePercent), Number(slippagePercent), Number(stopAtrMultiple), Number(targetR), Number(timeStopBars)];
  const [deposit, risk, fee, slippage, stopAtr, target, timeBars] = numeric;
  const dateSpan = Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`);
  const rangeValid = Number.isFinite(dateSpan) && dateSpan >= 0 && dateSpan <= 179 * 86_400_000;
  const fieldsValid = numeric.every(Number.isFinite) && deposit >= 100 && deposit <= 100_000_000
    && risk >= 0.01 && risk <= 5 && fee >= 0 && fee <= 5 && slippage >= 0 && slippage <= 5
    && stopAtr >= 0.25 && stopAtr <= 5 && target >= (activeSettings?.minTargetR ?? 2) && target <= 10
    && Number.isInteger(timeBars) && timeBars >= 1 && timeBars <= 2000;

  const formRequest = useMemo<BacktestRequest | null>(() => {
    if (!activeSettings || !rangeValid || !fieldsValid) return null;
    const dates = requestDates(startDate, endDate);
    return { strategy: 'trend-pullback', symbol: selectedSymbol, timeframe: '15m', ...dates,
      initialEquity: deposit, riskPercent: risk, feeRate: fee / 100, slippageRate: slippage / 100,
      stopAtrMultiple: stopAtr, targetR: target, trailingStopEnabled, timeStopBars: timeBars };
  }, [activeSettings, rangeValid, fieldsValid, startDate, endDate, selectedSymbol, deposit, risk, fee, slippage, stopAtr, target, trailingStopEnabled, timeBars]);
  const currentSignature = formRequest ? signature(formRequest) : null;
  const outdated = Boolean(result && currentSignature !== resultSignature);
  const report = useMemo(() => result && run?.request ? buildBacktestReport(result, run.request) : null, [result, run?.request]);
  const verdict = report && settings ? backtestVerdict(report, settings.minimumTradesForStats) : null;
  const robustness = useMemo(() => result && run?.request ? buildRobustnessSummary(result, run.request) : null, [result, run?.request]);

  // Reload persisted runs and recover an active server job after a browser refresh.
  useEffect(() => {
    let active = true;
    void fetchBacktestRuns().then((items) => {
      if (!active) return;
      setSavedRuns(items); setSavedRunsError(null);
      const resumable = items.find((item) => item.status === 'queued' || item.status === 'running');
      if (resumable && !runId) { setRun(resumable); setRunId(resumable.id); }
    })
      .catch((error: unknown) => { if (active) setSavedRunsError(error instanceof Error ? error.message : 'Saved runs are unavailable.'); });
    return () => { active = false; };
  }, [run?.status, runId]);

  // Poll only the authenticated run endpoint and keep the visible journal sanitized to returned state fields.
  useEffect(() => {
    if (!runId) return;
    let active = true; let timer: number | undefined;
    const poll = async () => {
      try {
        const next = await fetchBacktestRun(runId);
        if (!active) return;
        setRunError(null);
        setRun(next);
        const bucket = Math.floor(next.progress / 10) * 10;
        if (bucket > progressBucket.current && ['queued', 'running'].includes(next.status)) {
          progressBucket.current = bucket;
          setJournal((items) => [...items, { time: new Date().toISOString(), message: `Server replay progress: ${bucket}%.` }]);
        }
        if (next.status === 'completed' && next.result) {
          setResult(next.result); setResultSignature(signature(next.request));
          setJournal((items) => [...items, { time: next.finished_at ?? new Date().toISOString(),
            message: `Replay completed: ${next.result!.source.barsTested} bars tested, ${next.result!.trades.length} completed positions, ${next.result!.openPositions.length} still open.` }]);
          return;
        }
        if (next.status === 'failed' || next.status === 'cancelled') {
          setRunError(next.status === 'failed' ? errorLabel(next.error_code) : 'Replay was stopped.');
          setJournal((items) => [...items, { time: next.finished_at ?? new Date().toISOString(), message: next.status === 'failed' ? errorLabel(next.error_code) : 'Replay cancelled.' }]);
          return;
        }
        timer = window.setTimeout(() => void poll(), 1200);
      } catch (error) {
        if (!active) return;
        setRunError(error instanceof Error ? error.message : 'Backtest status is unavailable.');
        timer = window.setTimeout(() => void poll(), 3000);
      }
    };
    void poll();
    return () => { active = false; if (timer) window.clearTimeout(timer); };
  }, [runId]);

  const isRunning = run?.status === 'queued' || run?.status === 'running';
  const isBusy = isSubmitting || isRunning || walkForwardBusy || costSensitivityBusy;
  const selectedTrade = result?.trades.find((trade) => trade.positionId === selectedTradeId) ?? null;
  const selectedPlan = selectedTrade && result ? result.finalPlans.find((plan) => plan.id === selectedTrade.planId) : undefined;
  const chartCandles = useMemo(() => {
    const all = result?.source.priceCandles ?? [];
    if (!selectedTrade) return all;
    const from = selectedTrade.entryTime - 20 * 900; const to = selectedTrade.exitTime + 20 * 900;
    return all.filter((candle) => candle.time >= from && candle.time <= to);
  }, [result, selectedTrade]);
  // Before a replay exists, show only a same-symbol 15m dashboard preview. Never
  // present another symbol/timeframe's candles as the backtest's historical data.
  const previewCandles = useMemo(() => !result && selectedSymbol === initialSymbol && timeframe === '15m'
    && !marketLoading && !marketError ? candles : [],
  [candles, initialSymbol, marketError, marketLoading, result, selectedSymbol, timeframe]);
  const displayedChartCandles = result ? chartCandles : previewCandles;
  const chartOverlays = useMemo<ChartOverlay[]>(() => {
    if (!selectedTrade) return [];
    const overlays: ChartOverlay[] = [{ type: 'markers', data: [
      { time: selectedTrade.entryTime, position: 'belowBar', shape: 'arrowUp', color: '#36b37e', text: 'Entry' },
      { time: selectedTrade.exitTime, position: 'aboveBar', shape: 'arrowDown', color: '#e46c78', text: 'Exit' },
    ] }];
    if (selectedPlan) overlays.push({ type: 'priceLines', data: [
      { price: selectedPlan.invalidation, color: '#e46c78', title: 'Initial stop' },
      ...selectedPlan.targets.map((targetItem, index) => ({ price: targetItem.price, color: '#36b37e', title: `Target ${index + 1}` })),
    ] });
    return overlays;
  }, [selectedTrade, selectedPlan]);
  const filteredTrades = useMemo(() => (result?.trades ?? []).filter((trade) => {
    if (tradeFilter === 'winners' && trade.pnlAfterCosts <= 0) return false;
    if (tradeFilter === 'losers' && trade.pnlAfterCosts >= 0) return false;
    return exitFilter === 'all' || trade.exitReason.split(' + ').includes(exitFilter);
  }).slice().reverse(), [result, tradeFilter, exitFilter]);

  // The request signature covers every executable control; changed inputs mark the displayed artifact stale.
  async function startRun() {
    if (isBusy) return;
    if (!formRequest) { setRunError(!rangeValid ? 'Choose an inclusive date range no longer than 180 days.' : 'Check the highlighted settings.'); return; }
    setIsSubmitting(true);
    setRunError(null); setRunId(null); setRun(null); setResult(null); setResultSignature(null); setSelectedTradeId(null); progressBucket.current = 0;
    setJournal([{ time: new Date().toISOString(), message: `Queued ${formRequest.symbol} ${formRequest.timeframe} provider replay.` }]);
    try {
      const queued = await createBacktestRun(formRequest);
      setResultSignature(signature(formRequest)); setRunId(queued.id);
      setJournal((items) => [...items, { time: new Date().toISOString(), message: `Run ${queued.id} accepted by the server.` }]);
    } catch (error) { setRunError(error instanceof Error ? error.message : 'Backtest could not be queued.'); }
    finally { setIsSubmitting(false); }
  }

  async function stopRun() {
    if (!runId) return;
    try { await cancelBacktestRun(runId); setJournal((items) => [...items, { time: new Date().toISOString(), message: 'Stop requested; the server will cancel at a replay bar boundary.' }]); }
    catch (error) { setRunError(error instanceof Error ? error.message : 'Stop request failed.'); }
  }

  // Queue bounded training variants in order, then run the selected parameters on the later period.
  async function startWalkForward() {
    if (isBusy) return;
    if (!formRequest) { setWalkForwardError('Complete valid run settings before starting walk-forward.'); return; }
    stopRobustnessRun.current = false; setWalkForwardBusy(true); setWalkForwardError(null); setWalkForward(null);
    try {
      const summary = await runSingleWalkForward(formRequest, () => stopRobustnessRun.current, setWalkForwardStage);
      setWalkForward(summary); setSavedRuns(await fetchBacktestRuns());
    } catch (error) { setWalkForwardError(error instanceof Error ? error.message : 'Walk-forward analysis failed.'); }
    finally { setWalkForwardBusy(false); setWalkForwardStage(''); }
  }

  // Cost scenarios replay the same period and are discarded from comparison if provenance changes.
  async function startCostSensitivity() {
    if (isBusy) return;
    if (!run?.result) { setCostSensitivityError('Complete a backtest before running cost sensitivity.'); return; }
    stopRobustnessRun.current = false; setCostSensitivityBusy(true); setCostSensitivityError(null); setCostSensitivity(null);
    try {
      const scenarios = await runCostSensitivity(run.request, run.result, () => stopRobustnessRun.current, setCostSensitivityStage);
      setCostSensitivity(scenarios); setSavedRuns(await fetchBacktestRuns());
    } catch (error) { setCostSensitivityError(error instanceof Error ? error.message : 'Cost sensitivity replay failed.'); }
    finally { setCostSensitivityBusy(false); setCostSensitivityStage(''); }
  }

  // Queue a separate replay with the seeded entry baseline enabled; keep ordinary jobs lightweight.
  async function startRandomBaseline() {
    if (!run?.result || isBusy) return;
    setIsSubmitting(true);
    const request = { ...run.request, randomBaseline: true };
    setRunError(null); setRun(null); setRunId(null); setResult(null); setSelectedTradeId(null); progressBucket.current = 0;
    setJournal((items) => [...items, { time: new Date().toISOString(), message: 'Queued a separate replay with 20 seeded random-entry runs.' }]);
    try {
      const queued = await createBacktestRun(request);
      setResultSignature(signature(request)); setRunId(queued.id);
      setJournal((items) => [...items, { time: new Date().toISOString(), message: `Baseline run ${queued.id} accepted by the server.` }]);
    } catch (error) { setRunError(error instanceof Error ? error.message : 'Random-entry baseline could not be queued.'); }
    finally { setIsSubmitting(false); }
  }

  function applyPreset(value: 'Quick' | 'Realistic' | 'Stress') {
    setPreset(value);
    if (value === 'Quick') {
      const end = new Date(`${endDate}T00:00:00Z`); setStartDate(dateString(new Date(end.getTime() - 29 * 86_400_000)));
      if (settings) { setFeePercent(String(settings.feeRate * 100)); setSlippagePercent(String(settings.slippageRate * 100)); }
    } else if (value === 'Realistic' && settings) {
      setFeePercent(String(settings.feeRate * 100)); setSlippagePercent(String(settings.slippageRate * 100));
    } else if (value === 'Stress' && settings) {
      setFeePercent(String(Math.min(5, settings.feeRate * 200))); setSlippagePercent(String(Math.min(5, settings.slippageRate * 200)));
    }
  }

  function exportTrades() {
    if (!filteredTrades.length) return;
    const rows = [['Entry UTC', 'Exit UTC', 'Symbol', 'Side', 'Entry reason', 'Exit reason', 'Entry price', 'Exit price', 'Quantity', 'Net P&L', 'R', 'Fees', 'Slippage', 'Spread', 'MFE R', 'MAE R'],
      ...filteredTrades.map((trade) => [new Date(trade.entryTime * 1000).toISOString(), new Date(trade.exitTime * 1000).toISOString(),
        trade.symbol, 'Long', result?.finalPlans.find((plan) => plan.id === trade.planId)?.thesis ?? 'Plan rationale unavailable',
        trade.exitReason, trade.entryPrice, trade.exitPrice, trade.quantity, trade.pnlAfterCosts,
        trade.rMultipleAfterCosts, trade.fees, trade.slippage, trade.spread, trade.mfeR ?? '', trade.maeR ?? ''])];
    const csv = rows.map((row) => row.map(safeBacktestCsvCell).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = `paper-backtest-${selectedSymbol}.csv`; anchor.click(); window.setTimeout(() => URL.revokeObjectURL(url), 0);
  }

  const status = run?.status ?? 'idle';
  return <main className="page-frame space-y-3 pb-5">
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
      <div className="min-w-0">
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.16em] text-muted"><History className="h-3.5 w-3.5 text-primary" /> Research terminal <span className="rounded border border-border px-1.5 py-0.5 tracking-normal">ADMIN</span></div>
        <div className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1"><h1 className="text-xl font-semibold tracking-tight">Backtesting Centre</h1><span className="font-mono text-sm text-muted">{selectedSymbol} / 15m</span><span className="text-xs text-muted">Trend pullback · long only</span></div>
        <p className="mt-1 text-xs text-muted">Historical paper replay · provider candles · research only</p>
      </div>
      <div className="flex items-center gap-2">
        <span className={`inline-flex items-center gap-1.5 rounded border px-2 py-1 text-xs font-medium uppercase tracking-wide ${status === 'completed' ? 'border-success/40 text-success' : status === 'failed' || status === 'cancelled' ? 'border-danger/40 text-danger' : status === 'running' || status === 'queued' ? 'border-primary/40 text-primary' : 'border-border text-muted'}`}><span className="h-1.5 w-1.5 rounded-full bg-current" />{status}</span>
        <button type="button" disabled={isBusy || !formRequest || !settings} onClick={() => void startRun()} className="inline-flex min-h-8 items-center gap-1.5 rounded bg-primary px-3 text-xs font-semibold text-black disabled:opacity-50">{isBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}{isSubmitting ? 'Submitting' : isRunning ? 'Running' : walkForwardBusy ? 'Walk-forward running' : costSensitivityBusy ? 'Cost study running' : 'Run backtest'}</button>
      </div>
    </header>

    <section className="overflow-hidden border border-border bg-surface">
      <div className="flex min-h-10 flex-wrap items-center justify-between gap-2 border-b border-border px-3">
        <div className="flex items-center gap-2 text-xs"><span className="font-semibold text-text">{markets.find((item) => item.symbol === selectedSymbol)?.label ?? selectedSymbol}</span><span className="text-muted">{getMarketTypeLabel(markets.find((item) => item.symbol === selectedSymbol)?.marketType ?? 'crypto')}</span><span className="border-l border-border pl-2 font-mono text-muted">15m · OHLC</span>{result && <span className="border-l border-border pl-2 font-mono text-muted">{result.source.provider} · {result.barsProcessed.toLocaleString()} bars</span>}
        {!result && previewCandles.length > 0 && <span className="border-l border-border pl-2 font-mono text-muted">Dashboard preview · not replay data</span>}</div>
        {selectedTrade && <div className="text-xs text-primary">Focused trade {selectedTrade.positionId.slice(0, 10)} · {formatUtc(selectedTrade.entryTime)} → {formatUtc(selectedTrade.exitTime)}</div>}
      </div>
      <div className="h-[300px] md:h-[min(48vh,560px)]">
        {displayedChartCandles.length > 0 ? <PriceChart candles={displayedChartCandles} theme={theme} overlays={result ? chartOverlays : []} />
          : <div className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center"><span className="text-xs font-medium text-muted">{result ? 'The replay returned no chart candles' : 'Matching 15m preview is unavailable'}</span><span className="max-w-md text-xs text-muted">{result ? 'Check the run journal and historical-data coverage. The preview is not substituted for replay data.' : 'Choose the same symbol and 15m timeframe on the dashboard to preview its chart, or run a backtest to load the exact historical candles used by the replay.'}</span></div>}
      </div>
      {report && <div className="grid grid-cols-2 border-t border-border sm:grid-cols-3 lg:grid-cols-6">{[
        ['Net return', percent(report.netReturn), report.netReturn === null ? '' : report.netReturn >= 0 ? 'text-success' : 'text-danger'],
        ['Ending equity', money(report.endingEquity), 'text-text'], ['Max drawdown', percent(report.maxDrawdown), 'text-danger'],
        ['Win rate', percent(report.winRate), 'text-text'], ['Profit factor', report.profitFactor?.toFixed(2) ?? 'N/A', 'text-text'], ['Trades', String(report.tradeCount), 'text-text'],
      ].map(([label, value, color]) => <div key={label} className="border-r border-border px-3 py-2 last:border-r-0"><div className="text-xs uppercase tracking-wider text-muted">{label}</div><div className={`mt-0.5 text-sm font-semibold tabular-nums ${color}`}>{value}</div></div>)}</div>}
    </section>

    {(isBusy || runError || outdated) && <section className="border border-border bg-surface px-3 py-2"><div className="flex flex-wrap items-center gap-3 text-xs"><span className="font-semibold uppercase tracking-wider">Execution</span><span className="font-mono text-muted">Job {runId ?? '—'}</span><span className="capitalize">{run?.status ?? (isSubmitting ? 'submitting' : 'research running')}</span>{run?.started_at && <span className="text-muted">{formatElapsed(run.started_at)}</span>}{isRunning && <><progress aria-label="Backtest progress" max={100} value={run?.progress ?? 0} className="h-1.5 min-w-28 flex-1 accent-primary" /><span className="text-muted">{run?.progress ?? 0}%</span><button type="button" onClick={() => void stopRun()} className="rounded border border-border px-2 py-1">Cancel</button></>}{outdated && <span role="status" className="text-warning">Displayed result uses an earlier configuration</span>}{runError && <span role="alert" className="basis-full text-danger">{runError}</span>}</div></section>}

    <section className="overflow-hidden border border-border bg-surface">
      <nav aria-label="Backtest tabs" className="flex overflow-x-auto border-b border-border bg-surface-2/30 px-1">
        {tabs.map((item) => <button key={item} type="button" role="tab" aria-selected={tab === item} onClick={() => setTab(item)}
          className={`min-h-9 shrink-0 border-b-2 px-3 text-xs font-medium ${tab === item ? 'border-primary text-text' : 'border-transparent text-muted hover:text-text'}`}>{item}</button>)}
      </nav>
      <div role="tabpanel" aria-label={`${tab} tab`} className="min-h-[230px] max-h-[56vh] overflow-y-auto p-3 md:p-4">
        {tab === 'Settings' && <SettingsPanel
          selectedSymbol={selectedSymbol} setSelectedSymbol={setSelectedSymbol} startDate={startDate} setStartDate={setStartDate}
          endDate={endDate} setEndDate={setEndDate} initialEquity={initialEquity} setInitialEquity={setInitialEquity}
          feePercent={feePercent} setFeePercent={setFeePercent} slippagePercent={slippagePercent} setSlippagePercent={setSlippagePercent}
          riskPercent={riskPercent} setRiskPercent={setRiskPercent} settings={activeSettings} settingsError={settingsError}
          rangeValid={rangeValid} deposit={deposit} fee={fee} slippage={slippage} risk={risk} preset={preset} applyPreset={applyPreset} />}
        {tab === 'Inputs' && <InputsPanel stopAtrMultiple={stopAtrMultiple} setStopAtrMultiple={setStopAtrMultiple} targetR={targetR}
          setTargetR={setTargetR} trailingStopEnabled={trailingStopEnabled} setTrailingStopEnabled={setTrailingStopEnabled}
          timeStopBars={timeStopBars} setTimeStopBars={setTimeStopBars} settings={activeSettings} />}
        {tab === 'Results' && <ResultsPanel result={result} report={report} verdict={verdict} settings={settings} request={run?.request ?? null} />}
        {tab === 'Graph' && <GraphPanel result={result} report={report} theme={theme} />}
        {tab === 'Trades' && <TradesPanel trades={filteredTrades} allTrades={result?.trades ?? []} plans={result?.finalPlans ?? []} selectedTradeId={selectedTradeId}
          setSelectedTradeId={setSelectedTradeId} tradeFilter={tradeFilter} setTradeFilter={setTradeFilter} exitFilter={exitFilter}
          setExitFilter={setExitFilter} sideFilter={sideFilter} setSideFilter={setSideFilter} exportTrades={exportTrades} />}
        {tab === 'Journal' && <JournalPanel entries={journal} run={run} />}
        {tab === 'Robustness' && <RobustnessPanel summary={robustness} runs={savedRuns} error={savedRunsError}
          walkForward={walkForward} walkForwardBusy={walkForwardBusy} walkForwardStage={walkForwardStage}
          walkForwardError={walkForwardError} startWalkForward={() => void startWalkForward()}
          stopWalkForward={() => { stopRobustnessRun.current = true; }} canStart={Boolean(formRequest && !isBusy)}
          costSensitivity={costSensitivity} costSensitivityBusy={costSensitivityBusy} costSensitivityStage={costSensitivityStage}
          costSensitivityError={costSensitivityError} startCostSensitivity={() => void startCostSensitivity()}
          stopCostSensitivity={() => { stopRobustnessRun.current = true; }} canRunCostSensitivity={Boolean(run?.result && !isBusy)}
          startBaseline={() => void startRandomBaseline()} baselineBusy={isBusy} canRunBaseline={Boolean(run?.result && !isBusy)} />}
        {tab === 'Saved Runs' && <SavedRunsPanel runs={savedRuns} error={savedRunsError} onOpen={(saved) => { setRun(saved); setRunId(saved.id); setResult(saved.result); setResultSignature(saved.result ? signature(saved.request) : null); setSelectedSymbol(saved.request.symbol); setTab(saved.result ? 'Results' : 'Journal'); }} />}
      </div>

    </section>
  </main>;
}

// Layout helpers keep the dense tester controls accessible at desktop and mobile widths.
function Field({ id, label, children, error }: { id: string; label: string; children: React.ReactNode; error?: string }) {
  return <div><label htmlFor={id} className="mb-1 block text-xs text-muted">{label}</label>{children}
    {error && <p className="mt-1 text-xs text-danger">{error}</p>}</div>;
}
function inputClass(error = false) { return `control-input min-h-9 w-full ${error ? 'border-danger' : ''}`; }

// Settings are independent from the Dashboard chart and use the server's configured provider defaults.
function SettingsPanel(props: {
  selectedSymbol: string; setSelectedSymbol: (value: string) => void; startDate: string; setStartDate: (value: string) => void;
  endDate: string; setEndDate: (value: string) => void; initialEquity: string; setInitialEquity: (value: string) => void;
  feePercent: string; setFeePercent: (value: string) => void; slippagePercent: string; setSlippagePercent: (value: string) => void;
  riskPercent: string; setRiskPercent: (value: string) => void; settings: BacktestSettings | null; settingsError: string | null;
  rangeValid: boolean; deposit: number; fee: number; slippage: number; risk: number; preset: string;
  applyPreset: (value: 'Quick' | 'Realistic' | 'Stress') => void;
}) {
  const market = markets.find((item) => item.symbol === props.selectedSymbol);
  const [assetClass, setAssetClass] = useState<MarketType>(market?.marketType ?? 'crypto');
  useEffect(() => { if (market) setAssetClass(market.marketType); }, [market]);
  const classMarkets = markets.filter((item) => item.marketType === assetClass);
  return <div className="space-y-4">
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <Field id="bt-strategy" label="Strategy"><PopupSelect id="bt-strategy" ariaLabel="Strategy" className="w-full" value="trend-pullback" disabled options={[{ value: 'trend-pullback', label: 'Trend pullback · long only' }]} /></Field>
      <Field id="bt-asset-class" label="Asset class"><PopupSelect id="bt-asset-class" ariaLabel="Asset class" className="w-full" value={assetClass} onChange={(value) => { const next = value as MarketType; setAssetClass(next); const first = markets.find((item) => item.marketType === next); if (first) props.setSelectedSymbol(first.symbol); }} options={ALL_MARKET_TYPES.map((type) => ({ value: type, label: getMarketTypeLabel(type) }))} /></Field>
      <Field id="bt-symbol" label="Symbol"><PopupSelect id="bt-symbol" ariaLabel="Symbol" className="w-full" value={props.selectedSymbol} onChange={props.setSelectedSymbol}
        options={classMarkets.map((item) => ({ value: item.symbol, label: `${item.label} · ${item.symbol}` }))} /></Field>
      <Field id="bt-timeframe" label="Timeframe"><PopupSelect id="bt-timeframe" ariaLabel="Timeframe" className="w-full" value="15m" disabled options={[{ value: '15m', label: '15m OHLC' }]} /></Field>
      <Field id="bt-source" label="Data source"><input id="bt-source" className={inputClass()} value="Configured server provider" readOnly /></Field>
      <Field id="bt-start" label="Start date"><input id="bt-start" className={inputClass()} type="date" value={props.startDate} max={props.endDate} onChange={(event) => props.setStartDate(event.target.value)} /></Field>
      <Field id="bt-end" label="End date (inclusive)" error={!props.rangeValid ? 'Select a valid range up to 180 calendar days.' : undefined}>
        <input id="bt-end" className={inputClass(!props.rangeValid)} type="date" value={props.endDate} min={props.startDate} onChange={(event) => props.setEndDate(event.target.value)} /></Field>
      <Field id="bt-deposit" label="Initial deposit"><input id="bt-deposit" className={inputClass()} type="number" min="100" max="100000000" step="100" value={props.initialEquity} onChange={(event) => props.setInitialEquity(event.target.value)} /></Field>
      <Field id="bt-risk" label="Risk per trade (%)"><input id="bt-risk" className={inputClass()} type="number" min="0.01" max="5" step="0.05" value={props.riskPercent} onChange={(event) => props.setRiskPercent(event.target.value)} /></Field>
      <Field id="bt-fee" label="Fee per fill (%)"><input id="bt-fee" className={inputClass()} type="number" min="0" max="5" step="0.01" value={props.feePercent} onChange={(event) => props.setFeePercent(event.target.value)} /></Field>
      <Field id="bt-slippage" label="Slippage per fill (%)"><input id="bt-slippage" className={inputClass()} type="number" min="0" max="5" step="0.01" value={props.slippagePercent} onChange={(event) => props.setSlippagePercent(event.target.value)} /></Field>
    </div>
    <div className="flex flex-wrap items-center gap-2">
      <span className="mr-1 text-xs text-muted">Presets</span>
      {(['Quick', 'Realistic', 'Stress'] as const).map((item) => <button key={item} type="button" aria-pressed={props.preset === item} onClick={() => props.applyPreset(item)} className={`rounded border px-2.5 py-1.5 text-xs ${props.preset === item ? 'border-primary text-primary' : 'border-border text-muted'}`}>{item}</button>)}
      <span className="text-xs text-muted">Quick uses 30 days; Realistic uses configured costs; Stress doubles configured costs.</span>
    </div>
    <div className="grid grid-cols-1 gap-2 border-t border-border pt-3 text-xs text-muted sm:grid-cols-2 xl:grid-cols-4">
      <div><b className="text-text">Modelling:</b> closed 15m bars generate signals; 1m OHLC bars monitor fills and exits.</div>
      <div><b className="text-text">Fill timing:</b> qualified signals open at Backtest Kit’s current 1m VWAP.</div>
      <div><b className="text-text">Direction:</b> long-only spot model for historical research.</div>
      <div><b className="text-text">Spread:</b> configured per symbol as a full bid/ask width; half is charged adversely on entry and exit. Missing spread assumptions block a backtest.</div>
    </div>
    {props.settingsError && <p role="alert" className="text-xs text-danger">{props.settingsError}</p>}
    {props.settings && <p className="text-xs text-muted">Server defaults for {market?.label ?? props.selectedSymbol}: deposit {money(props.settings.initialEquity)}, risk {props.settings.riskPercent}%, fee {(props.settings.feeRate * 100).toFixed(3)}%, slippage {(props.settings.slippageRate * 100).toFixed(3)}%. Costs are configurable assumptions, not broker quotes.</p>}
  </div>;
}

// Strategy parameters are editable only where the server replay accepts and validates them.
function InputsPanel(props: { stopAtrMultiple: string; setStopAtrMultiple: (value: string) => void; targetR: string; setTargetR: (value: string) => void;
  trailingStopEnabled: boolean; setTrailingStopEnabled: (value: boolean) => void; timeStopBars: string; setTimeStopBars: (value: string) => void; settings: BacktestSettings | null }) {
  return <div className="space-y-4">
    <p className="max-w-4xl text-xs leading-5 text-muted">Entry rule: aligned bullish daily and 4-hour context, a 1-hour pullback into the support zone with a bullish reclaim, then a 15-minute close trigger. The current planner has no other entry parameters.</p>
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <Field id="bt-stop-atr" label="Initial stop · ATR multiple"><input id="bt-stop-atr" className={inputClass()} type="number" min="0.25" max="5" step="0.25" value={props.stopAtrMultiple} onChange={(event) => props.setStopAtrMultiple(event.target.value)} /></Field>
      <Field id="bt-target-r" label="Minimum target (R)"><input id="bt-target-r" className={inputClass()} type="number" min={props.settings?.minTargetR ?? 2} max="10" step="0.25" value={props.targetR} onChange={(event) => props.setTargetR(event.target.value)} /></Field>
      <Field id="bt-time-stop" label="Time exit · 15m bars"><input id="bt-time-stop" className={inputClass()} type="number" min="1" max="2000" step="1" value={props.timeStopBars} onChange={(event) => props.setTimeStopBars(event.target.value)} /></Field>
      <div className="flex items-end"><label className="flex min-h-9 items-center gap-2 text-xs"><input type="checkbox" checked={props.trailingStopEnabled} onChange={(event) => props.setTrailingStopEnabled(event.target.checked)} /> Enable trailing stop</label></div>
    </div>
    <p className="text-xs text-muted">Position notional is the risk budget divided by planned entry-to-stop distance, capped at the initial deposit. Target is at least the selected R multiple and may use the next qualifying resistance.</p>
    <p className="text-xs text-muted">Forward split, open-prices-only modelling, execution delay overrides, and shorts are not available in this replay version.</p>
  </div>;
}

// Results expose formulas and no-trade diagnostics alongside the plain verdict.
function ResultsPanel(props: { result: BacktestResult | null; report: ReturnType<typeof buildBacktestReport> | null;
  verdict: ReturnType<typeof backtestVerdict> | null; settings: BacktestSettings | null; request: BacktestRequest | null }) {
  if (!props.result || !props.report) return <EmptyResult />;
  const { result, report, verdict } = props;
  const rows: Array<[string, string]> = [
    ['Net return', percent(report.netReturn)], ['Buy-and-hold return', percent(report.buyHoldReturn)],
    ['Max equity drawdown', percent(report.maxDrawdown)], ['Buy-and-hold drawdown', percent(report.buyHoldDrawdown)],
    ['Completed position trades', String(report.tradeCount)], ['Win rate', percent(report.winRate)],
    ['Average net win', money(report.averageWin)], ['Average net loss', money(report.averageLoss)],
    ['Expectancy', report.expectancyR === null ? 'N/A' : `${report.expectancyR.toFixed(2)}R / trade`],
    ['Profit factor', report.profitFactor === null ? 'N/A' : report.profitFactor.toFixed(2)],
    ['Exposure', percent(report.exposurePct === null ? null : report.exposurePct / 100)], ['Total costs', money(report.totalCosts)],
    ['Gross profit', money(report.grossProfit)], ['Gross loss', money(report.grossLoss)],
    ['Recovery factor', report.recoveryFactor === null ? 'N/A' : report.recoveryFactor.toFixed(2)],
    ['Expected payoff', money(report.expectedPayoff)], ['Open positions at end', String(report.openPositions)],
    ['Long positions', String(report.longTrades)], ['Short positions', String(report.shortTrades)],
    ['Largest win', money(report.largestWin)], ['Largest loss', money(report.largestLoss)],
    ['Longest win streak', String(report.maxWinStreak)], ['Longest loss streak', String(report.maxLossStreak)],
    ['Average holding', report.averageHoldingBars === null ? 'N/A' : `${report.averageHoldingBars.toFixed(1)} 15m bars`],
    ['Sharpe ratio', 'N/A · irregular session gaps prevent regular time-based returns'],
  ];
  const quality = result.source.coverage['15m'];
  const executionQuality = result.source.coverage['1m'];
  const assumptions = result.assumptions;
  const reasons = result.finalPlans.flatMap((plan) => plan.lastReason ? [plan.lastReason] : []);
  return <div className="space-y-4">
    <div className="rounded-lg border border-primary/30 bg-primary/5 p-3">
      <div className="text-sm font-semibold text-text">{verdict?.title ?? 'Exploratory result'}</div>
      {verdict?.reasons.map((reason) => <p key={reason} className="mt-1 text-xs text-muted">{reason}</p>)}
    </div>
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5">{rows.map(([label, value]) => <div key={label} className="rounded border border-border p-2.5">
      <div className="text-xs text-muted">{label}</div><div className="mt-1 break-words text-sm font-medium tabular-nums text-text">{value}</div>
    </div>)}</div>
    <section aria-label="Simulation assumptions" className="rounded border border-border bg-surface-2/30 p-3">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-xs font-semibold text-text">How this backtest ran</h3>
        <span className="font-mono text-xs text-muted">{result.engineVersions.execution ?? result.engineVersions.replay ?? 'Engine version unavailable'}</span>
      </div>
      <div className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-2 xl:grid-cols-3">
        <Assumption label="Decision and execution bars" value={`${assumptions.decisionTimeframe} closed bars generate signals · ${assumptions.executionTimeframe} candles monitor fills and exits.`} />
        <Assumption label="Entry price" value={assumptions.entryPriceMethod} />
        <Assumption label="Costs per fill" value={`${percent(assumptions.feeRate)} fee · ${percent(assumptions.slippageRate)} slippage, charged on entry and exit.`} />
        <Assumption label="Full bid/ask spread" value={`${assumptions.spread ? (assumptions.spread.type === 'absolute' ? `${assumptions.spread.value} quote-price units` : `${percent(assumptions.spread.value)} of price`) : 'Not recorded in this saved run'} · half per side.`} />
        <Assumption label="Position sizing" value={`${assumptions.riskPercent}% risk target on ${money(assumptions.initialEquity)}; ${assumptions.sizingRule}.`} />
        <Assumption label="Stops and targets" value={`Stop ${assumptions.stopAtrMultiple}× ATR · target ≥ ${assumptions.targetR}R; exits watched on 1m candles.`} />
        <Assumption label="Trade management" value={`${assumptions.trailingStopEnabled ? `Break-even at ${assumptions.breakEvenR}R; ATR/structure trail from ${assumptions.trailStartR}R (${assumptions.trailingAtrMultiple}× ATR).` : 'Trailing stop disabled.'} Time stop after ${assumptions.timeStopBars} 15m bars if progress is below ${assumptions.minimumTimeStopProgressR}R.`} />
        <Assumption label="Market data" value={`${result.source.provider} · ${result.source.sourceInstrument}`} />
        <Assumption label="Fetched candle coverage" value={executionQuality
          ? `1m ${executionQuality.bars.toLocaleString()} bars / ${executionQuality.gaps} gaps · 15m ${quality?.bars.toLocaleString() ?? 'N/A'} bars / ${quality?.gaps ?? 'N/A'} gaps`
          : `15m ${quality?.bars.toLocaleString() ?? 'N/A'} bars / ${quality?.gaps ?? 'N/A'} gaps · 1m execution coverage unavailable`} />
      </div>
    </section>
    <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
      <div className="rounded border border-border p-3"><b>Data quality</b><p className="mt-1 text-muted">{result.barsProcessed} bars tested · {quality?.gaps ?? 'N/A'} fetched-series gaps · {quality?.flatBars ?? 'N/A'} flat bars · {quality?.warmupBars ?? 'N/A'} warmup bars</p><p className="mt-1 text-muted">Fetched coverage, including warmup: {quality ? `${formatUtc(quality.start)} – ${formatUtc(quality.end)}` : 'N/A'}</p></div>
      <div className="rounded border border-border p-3"><b>Run identity</b><p className="mt-1 break-all text-muted">{result.source.provider} · {result.source.sourceInstrument} · data {result.source.dataHash.slice(0, 16)} · config {result.configHash.slice(0, 16)} · code {result.source.codeRevision}</p></div>
    </div>
    {!report.tradeCount && <div className="rounded border border-warning/30 bg-warning/5 p-3 text-xs">
      <b>Why no trades?</b><p className="mt-1 text-muted">{result.finalPlans.length ? 'Plans were evaluated but none opened and closed in the selected range.' : 'No valid plans were generated. The replay does not retain a count of every per-bar no-signal check.'}</p>
      {!!reasons.length && <ul className="mt-2 list-disc pl-5 text-muted">{reasons.slice(0, 8).map((reason, index) => <li key={`${reason}-${index}`}>{reason}</li>)}</ul>}
    </div>}
    <Breakdown title="Results by entry hour (UTC)" rows={report.byHour} />
    <Breakdown title="Results by weekday (UTC)" rows={report.byWeekday} />
    <Breakdown title="Results by month (UTC)" rows={report.byMonth} />
    <details className="text-xs text-muted"><summary className="cursor-pointer">Metric definitions</summary><p className="mt-2">Net return = final marked equity ÷ initial deposit − 1. Drawdown = largest peak-to-trough decline from bar-level marked equity. Win rate counts completed positions. Expectancy is mean net R. Profit factor = net winning P&amp;L ÷ absolute net losing P&amp;L. Recovery factor = net profit ÷ maximum drawdown in currency. Costs include entry and exit fees, slippage and spread for strategy trades. Buy-and-hold invests the initial deposit at the first in-range close and pays the same fee, slippage and configured half-spread on entry and exit. Exposure is the share of replay bars with an open position. Stats verdict threshold: {props.settings?.minimumTradesForStats ?? 'server configured'} completed positions.</p></details>
  </div>;
}

function Assumption({ label, value }: { label: string; value: string }) {
  return <div className="rounded border border-border/70 p-2">
    <div className="text-xs font-medium text-text">{label}</div>
    <p className="mt-1 break-words text-muted">{value}</p>
  </div>;
}

// The Graph tab uses line plots only and keeps drawdown below the account-value curves.
function GraphPanel({ result, report, theme }: { result: BacktestResult | null; report: ReturnType<typeof buildBacktestReport> | null; theme: 'light' | 'dark' }) {
  return report && result ? <BacktestGraph report={report} theme={theme} /> : <EmptyResult />;
}

// Trade filters and CSV export operate on completed position-level results, including their partial exit totals.
function TradesPanel(props: { trades: BacktestTrade[]; allTrades: BacktestTrade[]; plans: BacktestResult['finalPlans']; selectedTradeId: string | null;
  setSelectedTradeId: (value: string | null) => void; tradeFilter: TradeFilter; setTradeFilter: (value: TradeFilter) => void;
  exitFilter: string; setExitFilter: (value: string) => void; sideFilter: 'all' | 'long';
  setSideFilter: (value: 'all' | 'long') => void; exportTrades: () => void }) {
  const reasons = [...new Set(props.allTrades.flatMap((trade) => trade.exitReason.split(' + ')))].sort();
  const setTradeSelected = props.setSelectedTradeId;
  const rows = useMemo<TradeGridRow[]>(() => props.trades.map((trade) => ({
    ...trade,
    entryReasonLabel: props.plans.find((plan) => plan.id === trade.planId)?.thesis ?? 'Plan rationale unavailable',
    sideLabel: 'Long',
    mfeMaeLabel: `${trade.mfeR == null ? '--' : `${trade.mfeR.toFixed(2)}R`} / ${trade.maeR == null ? '--' : `${trade.maeR.toFixed(2)}R`}`,
  })), [props.plans, props.trades]);
  const columns = useMemo<GridColDef<TradeGridRow>[]>(() => [
    { field: 'entryTime', headerName: 'Entry UTC', minWidth: 130, flex: 1, renderCell: ({ row }) => <button type="button" aria-label={`Focus ${row.symbol} trade, ${row.exitReason}, ${money(row.pnlAfterCosts)}`} onClick={() => setTradeSelected(row.positionId)} className="underline decoration-border underline-offset-2">{formatUtc(row.entryTime)}</button> },
    { field: 'exitTime', headerName: 'Exit UTC', minWidth: 130, flex: 1, renderCell: ({ row }) => formatUtc(row.exitTime) },
    { field: 'sideLabel', headerName: 'Side', width: 70 },
    { field: 'entryReasonLabel', headerName: 'Entry reason', minWidth: 180, flex: 1.5 },
    { field: 'exitReason', headerName: 'Exit reason', minWidth: 150, flex: 1 },
    { field: 'entryPrice', headerName: 'Entry', type: 'number', width: 100, align: 'right', headerAlign: 'right' },
    { field: 'exitPrice', headerName: 'Exit', type: 'number', width: 100, align: 'right', headerAlign: 'right' },
    { field: 'quantity', headerName: 'Qty', type: 'number', width: 95, align: 'right', headerAlign: 'right', valueFormatter: (value) => Number(value).toPrecision(5) },
    { field: 'pnlAfterCosts', headerName: 'Net P&L', type: 'number', width: 115, align: 'right', headerAlign: 'right', renderCell: ({ row }) => <span className={row.pnlAfterCosts >= 0 ? 'text-success' : 'text-danger'}>{money(row.pnlAfterCosts)}</span> },
    { field: 'rMultipleAfterCosts', headerName: 'R', type: 'number', width: 70, align: 'right', headerAlign: 'right', valueFormatter: (value) => `${Number(value).toFixed(2)}R` },
    { field: 'fees', headerName: 'Fees', type: 'number', width: 95, align: 'right', headerAlign: 'right', valueFormatter: (value) => money(Number(value)) },
    { field: 'slippage', headerName: 'Slip', type: 'number', width: 95, align: 'right', headerAlign: 'right', valueFormatter: (value) => money(Number(value)) },
     { field: 'spread', headerName: 'Spread', type: 'number', width: 100, align: 'right', headerAlign: 'right', valueFormatter: (value) => money(Number(value)) },
    { field: 'barsHeld', headerName: 'Bars', type: 'number', width: 60, align: 'right', headerAlign: 'right' },
    { field: 'mfeMaeLabel', headerName: 'MFE / MAE', width: 115, align: 'right', headerAlign: 'right' },
  ], [setTradeSelected]);
  return <div className="space-y-3">
    <div className="flex flex-wrap items-center gap-2">
      <label className="text-xs text-muted" htmlFor="bt-trade-filter">Outcome</label><PopupSelect id="bt-trade-filter" ariaLabel="Outcome" className="w-32" value={props.tradeFilter} onChange={(value) => props.setTradeFilter(value as TradeFilter)} options={[{ value: 'all', label: 'All' }, { value: 'winners', label: 'Winners' }, { value: 'losers', label: 'Losers' }]} />
      <label className="text-xs text-muted" htmlFor="bt-side-filter">Side</label><PopupSelect id="bt-side-filter" ariaLabel="Side" className="w-40" value={props.sideFilter} onChange={(value) => props.setSideFilter(value as 'all' | 'long')} options={[{ value: 'all', label: 'All' }, { value: 'long', label: 'Long only · engine' }]} />
      <label className="text-xs text-muted" htmlFor="bt-exit-filter">Exit reason</label><PopupSelect id="bt-exit-filter" ariaLabel="Exit reason" className="w-44" value={props.exitFilter} onChange={props.setExitFilter} options={[{ value: 'all', label: 'All reasons' }, ...reasons.map((reason) => ({ value: reason, label: reason }))]} />
      <Button type="button" variant="outline" size="sm" disabled={!props.trades.length} onClick={props.exportTrades} className="ml-auto inline-flex min-h-8 items-center gap-1.5 rounded border border-border bg-transparent px-2 text-xs disabled:opacity-50"><Download aria-hidden="true" className="h-3 w-3" />Export CSV</Button>
    </div>
    {!props.allTrades.length ? <EmptyResult message="No completed trades in this run. The Results tab shows why the sample may be empty." /> : !props.trades.length ? <EmptyResult message="No trades match these filters." /> :
      <div className="h-[min(460px,52vh)] min-h-[320px] min-w-[1100px] overflow-hidden rounded border border-border bg-surface" aria-label="Completed backtest trades">
        <Suspense fallback={<div className="grid h-full place-items-center text-xs text-muted" role="status">Loading trade grid…</div>}>
          <DataGrid rows={rows} columns={columns} getRowId={(row) => row.positionId} onRowClick={(params) => props.setSelectedTradeId(String(params.id))}
            getRowClassName={(params) => String(params.id) === props.selectedTradeId ? 'selected-trade-row' : ''}
            disableRowSelectionOnClick density="compact" rowHeight={32} columnHeaderHeight={34} pageSizeOptions={[10, 25, 50, 100]}
            initialState={{ pagination: { paginationModel: { pageSize: 25, page: 0 } } }} />
        </Suspense>
      </div>}
    <p className="text-xs text-muted">Click a row to focus the price chart above. Partial exits are combined into one position row; open positions are reported separately.</p>
  </div>;
}

// Journal rows combine locally timestamped UI actions with server-reported progress and run results.
function SavedRunsPanel({ runs, error, onOpen }: { runs: BacktestRun[]; error: string | null; onOpen: (run: BacktestRun) => void }) {
  if (error) return <p role="alert" className="text-xs text-danger">{error}</p>;
  if (!runs.length) return <EmptyResult message="No persisted backtest runs are available for this account." />;
  return <div className="overflow-auto"><table className="w-full min-w-[780px] text-left text-xs"><thead className="sticky top-0 bg-surface text-muted"><tr>{['Run', 'Instrument', 'Strategy', 'Period', 'Created', 'State', 'Return', 'Drawdown', 'Trades', ''].map((title) => <th key={title} className="border-b border-border px-2 py-2 font-medium">{title}</th>)}</tr></thead><tbody>
    {runs.map((item) => { const summary = item.result ? buildBacktestReport(item.result, item.request) : null; return <tr key={item.id} className="border-b border-border/60 hover:bg-surface-2/30">
      <td className="px-2 py-2 font-mono">{item.id.slice(0, 10)}</td><td className="px-2 py-2">{item.request.symbol} · {item.request.timeframe}</td><td className="px-2 py-2">Trend pullback</td>
      <td className="px-2 py-2">{formatUtc(Date.parse(item.request.start) / 1000)} – {formatUtc(Date.parse(item.request.end) / 1000)}</td><td className="px-2 py-2">{new Date(item.created_at).toLocaleString()}</td>
      <td className="px-2 py-2 capitalize">{item.status}</td><td className="px-2 py-2">{percent(summary?.netReturn)}</td><td className="px-2 py-2">{percent(summary?.maxDrawdown)}</td><td className="px-2 py-2">{summary?.tradeCount ?? '—'}</td>
      <td className="px-2 py-2"><button type="button" onClick={() => onOpen(item)} className="rounded border border-border px-2 py-1">Open</button></td></tr>; })}
  </tbody></table></div>;
}

function JournalPanel({ entries, run }: { entries: JournalEntry[]; run: BacktestRun | null }) {
  if (!entries.length) return <EmptyResult message="Start a run to record its queue, progress, completion, or sanitized error status here." />;
  return <div className="space-y-2 font-mono text-xs">
    {run?.result && <div className="rounded border border-border bg-surface-2/30 p-2 text-muted">Source {run.result.source.provider} · {run.result.source.sourceInstrument} · {run.result.source.dataHash} · engine {run.result.engineVersions.execution ?? run.result.engineVersions.replay ?? 'version unavailable'}.</div>}
    {entries.map((entry, index) => <div key={`${entry.time}-${index}`} className="grid grid-cols-[150px_1fr] gap-3 border-b border-border/50 py-1.5"><time className="text-muted">{new Date(entry.time).toISOString()}</time><span>{entry.message}</span></div>)}
    {run?.status === 'completed' && <p className="pt-2 text-muted">Per-bar planner diagnostics and order rejection events are not yet persisted by the replay API.</p>}
  </div>;
}

// Robustness estimates stay visibly exploratory and compare only saved server results.
function RobustnessPanel(props: { summary: ReturnType<typeof buildRobustnessSummary> | null; runs: BacktestRun[]; error: string | null;
  walkForward: WalkForwardResult | null; walkForwardBusy: boolean; walkForwardStage: string; walkForwardError: string | null;
  startWalkForward: () => void; stopWalkForward: () => void; canStart: boolean;
  costSensitivity: CostSensitivityResult[] | null; costSensitivityBusy: boolean; costSensitivityStage: string;
  costSensitivityError: string | null; startCostSensitivity: () => void; stopCostSensitivity: () => void; canRunCostSensitivity: boolean;
  startBaseline: () => void; baselineBusy: boolean; canRunBaseline: boolean }) {
  const { summary, runs, error } = props;
  const comparable = runs.filter((item) => item.status === 'completed' && item.result).slice(0, 10).map(summarizeSavedRun);
  if (!summary) return <EmptyResult message="Complete a server replay to calculate the resampling and split summaries." />;
  return <div className="space-y-4 text-xs">
    <section className="rounded border border-warning/30 bg-warning/5 p-3">
      <h3 className="font-semibold">Exploratory robustness checks</h3>
      <p className="mt-1 text-muted">These checks do not promote or activate a strategy. The half-period split is retrospective, not an untouched holdout.</p>
    </section>
    <section className="grid gap-3 md:grid-cols-2">
      <div className="rounded border border-border p-3">
        <h3 className="font-medium">Seeded bootstrap · trade expectancy</h3>
        {summary.bootstrap ? <p className="mt-2 text-muted">95% resampling interval: {summary.bootstrap.lower.toFixed(2)}R to {summary.bootstrap.upper.toFixed(2)}R; median {summary.bootstrap.median.toFixed(2)}R, {summary.bootstrap.samples} completed trades.</p>
          : <p className="mt-2 text-muted">No completed trades to resample.</p>}
        <p className="mt-1 text-xs text-muted">Resampling estimate only; it is not a forecast and does not model trade ordering or market dependence.</p>
      </div>
      <div className="rounded border border-border p-3">
        <h3 className="font-medium">Retrospective first half / second half</h3>
        <p className="mt-2 text-muted">First half: {percent(summary.split.inSampleReturn)} · {summary.split.inSampleTrades} entries. Second half: {percent(summary.split.outOfSampleReturn)} · {summary.split.outOfSampleTrades} entries.</p>
        <p className="mt-1 text-xs text-muted">The strategy was not tuned on the first half by this report. This split is not a pre-registered or untouched out-of-sample test.</p>
      </div>
    </section>
    <section className="rounded border border-border p-3">
      <h3 className="font-medium">Seeded random-entry baseline</h3>
      {summary.randomBaseline?.returnPct !== null && summary.randomBaseline ? <p className="mt-2 text-muted">Mean net return {percent(summary.randomBaseline.returnPct / 100)} · mean max drawdown {percent(summary.randomBaseline.maxDrawdownPct === null ? null : summary.randomBaseline.maxDrawdownPct / 100)} · {summary.randomBaseline.runs} seeded runs · {summary.randomBaseline.positionsPerRun?.toFixed(1) ?? 'N/A'} positions per run.</p>
        : <><p className="mt-2 text-muted">Unavailable: {summary.randomBaseline?.unavailableReason ?? 'Not calculated for this run.'}</p>
          <button type="button" disabled={props.baselineBusy || !props.canRunBaseline} onClick={props.startBaseline}
            className="mt-2 min-h-8 rounded bg-primary px-3 text-xs font-semibold text-black disabled:opacity-50">Run 20 seeded random-entry runs</button>
          {props.baselineBusy && <span role="status" className="ml-2 text-muted">Baseline replay is running with the server job.</span>}</>}
      <p className="mt-1 text-xs text-muted">Randomized entry timing uses the server paper replay and configured costs. This resampling baseline is exploratory, not a forecast or promotion result.</p>
    </section>
    <section className="rounded border border-border p-3">
      <h3 className="font-medium">Cost sensitivity · full replays</h3>
      <p className="mt-1 text-xs text-muted">Runs the same historical range through the server engine at half and double fee/slippage rates; the configured spread remains unchanged. A comparison is shown only when provider, source instrument, data hash and code revision match the current run.</p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" disabled={!props.canRunCostSensitivity || props.costSensitivityBusy} onClick={props.startCostSensitivity}
          className="min-h-8 rounded bg-primary px-3 text-xs font-semibold text-black disabled:opacity-50">Run cost scenarios</button>
        {props.costSensitivityBusy && <button type="button" onClick={props.stopCostSensitivity} className="min-h-8 rounded border border-border px-3 text-xs">Stop after current replay</button>}
        {props.costSensitivityBusy && <span role="status" className="text-muted">{props.costSensitivityStage}</span>}
      </div>
      {props.costSensitivityError && <p role="alert" className="mt-2 text-danger">{props.costSensitivityError}</p>}
      {props.costSensitivity && <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
        <Metric label="Current configured costs" value="See Results tab" />
        {props.costSensitivity.map((row) => <Metric key={row.multiplier} label={`${row.multiplier}× · ${percent(row.feeRate)} fee / ${percent(row.slippageRate)} slip`} value={`${percent(row.netReturn)} · ${row.trades} trades`} />)}
        {!props.costSensitivity.length && <p className="text-muted">No distinct scenario fits the server cost bounds for these settings.</p>}
      </div>}
    </section>
    <section className="rounded border border-border p-3">
      <h3 className="font-medium">Single-split walk-forward</h3>
      <p className="mt-1 text-xs text-muted">Up to three stop-distance variants are ranked on the first half only. The best setting is replayed on the later half. This is one historical split, not a multi-window walk-forward study or live forward validation. Server jobs are queued sequentially.</p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" disabled={!props.canStart || props.walkForwardBusy} onClick={props.startWalkForward}
          className="min-h-8 rounded bg-primary px-3 text-xs font-semibold text-black disabled:opacity-50">Run walk-forward study</button>
        {props.walkForwardBusy && <button type="button" onClick={props.stopWalkForward} className="min-h-8 rounded border border-border px-3 text-xs">Stop after current replay</button>}
        {props.walkForwardBusy && <span role="status" className="text-muted">{props.walkForwardStage}</span>}
      </div>
      {props.walkForwardError && <p role="alert" className="mt-2 text-danger">{props.walkForwardError}</p>}
      {props.walkForward && <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Metric label="Variants tried" value={String(props.walkForward.variantsTried)} />
        <Metric label="Selected stop" value={`${props.walkForward.selectedStopAtrMultiple.toFixed(2)} ATR`} />
        <Metric label="Training return" value={percent(props.walkForward.trainingReturn)} />
        <Metric label="Later-period return" value={percent(props.walkForward.testReturn)} />
        <p className="col-span-full text-xs text-muted">{props.walkForward.testTrades} later-period trades · {props.walkForward.provider} / {props.walkForward.sourceInstrument} · code {props.walkForward.codeRevision}. The historical later period is exploratory, not untouched forward evidence.</p>
      </div>}
    </section>
    <section className="rounded border border-border p-3">
      <h3 className="font-medium">Saved run comparison</h3>
      {error ? <p role="alert" className="mt-2 text-danger">{error}</p> : comparable.length ? <div className="mt-2 overflow-x-auto"><table className="w-full text-left"><thead><tr className="text-muted"><th className="p-1">Run</th><th className="p-1">Market</th><th className="p-1">Dates</th><th className="p-1">Provider</th><th className="p-1">State</th><th className="p-1">Net return</th><th className="p-1">Trades</th></tr></thead><tbody>{comparable.map((item) => <tr key={item.id} className="border-t border-border/60"><td className="p-1 font-mono">{item.id.slice(0, 8)}</td><td className="p-1">{item.symbol} · {item.timeframe}</td><td className="p-1">{item.range}</td><td className="p-1">{item.provider}</td><td className="p-1">{item.status}</td><td className="p-1">{percent(item.netReturn)}</td><td className="p-1">{item.trades}</td></tr>)}</tbody></table></div>
        : <p className="mt-2 text-muted">No saved completed runs are available to compare.</p>}
      <p className="mt-1 text-xs text-muted">Comparisons retain each run’s own market, dates, source and settings; review those details before comparing returns.</p>
    </section>
  </div>;
}

function Metric({ label, value }: { label: string; value: string }) {
  return <div className="rounded bg-surface-2/40 p-2"><div className="text-muted">{label}</div><div className="mt-1 font-medium">{value}</div></div>;
}

function EmptyResult({ message = 'Run a backtest to populate this tab.' }: { message?: string }) {
  return <div className="flex min-h-40 items-center justify-center rounded border border-dashed border-border px-5 text-center text-xs text-muted">{message}</div>;
}
function Breakdown({ title, rows }: { title: string; rows: Array<{ label: string; trades: number; netPnl: number }> }) {
  if (!rows.length) return null;
  return <details className="text-xs"><summary className="cursor-pointer font-medium text-muted">{title}</summary>
    <div className="mt-2 flex flex-wrap gap-2">{rows.map((row) => <div key={row.label} className="min-w-28 rounded border border-border px-2 py-1.5"><b>{row.label}</b><div className="text-muted">{row.trades} trades · {money(row.netPnl)}</div></div>)}</div></details>;
}
function formatUtc(seconds: number): string { return new Date(seconds * 1000).toISOString().replace('T', ' ').slice(0, 16); }
function formatElapsed(startedAt?: string | null): string {
  if (!startedAt) return 'waiting for worker';
  const seconds = Math.max(0, Math.floor((Date.now() - Date.parse(startedAt)) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')} elapsed`;
}
