import { supabase } from './supabase';
import { readJsonSafe } from '../../shared/http';
import type { Candle, MarketDataIdentity, MarketDataProvider, MarketType, MLPrediction, Timeframe } from './types';
import type { TrendSnapshot } from './trend';
import type { TradeDecision } from '../../backend/src/engines/decision-engine';

export async function authenticatedBackendRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) throw new Error('Authentication required.');
  const headers = new Headers(init.headers);
  if (init.body !== undefined) headers.set('Content-Type', 'application/json');
  headers.set('Authorization', `Bearer ${session.access_token}`);
  let response: Response;
  try {
    response = await fetch(path, { ...init, headers });
  } catch {
    throw new Error('The trading backend is unreachable. Run `npm run dev` to start the API and web app, then retry.');
  }
  const { raw, payload } = await readJsonSafe<T & { error?: string; reason?: string }>(response);
  if (!response.ok) {
    if (payload?.error) {
      const blockers = (payload as { blockers?: unknown }).blockers;
      const blockerText = Array.isArray(blockers) ? blockers.filter((item): item is string => typeof item === 'string').join('; ') : '';
      throw new Error(blockerText ? payload.error + ' ' + blockerText : payload.error);
    }
    if (response.status !== 401 && (!raw || [502, 503, 504].includes(response.status))) {
      throw new Error('The trading backend is unreachable. Check that it is running, then retry.');
    }
    throw new Error(`Backend request failed (${response.status}).`);
  }
  if (payload === null) throw new Error('The backend returned an empty or invalid response.');
  return payload;
}

export type BackendDecision = TradeDecision & {
  seriesRevision: number;
  candleTime: number;
  researchContext: {
    status: 'used' | 'not_applicable' | 'unavailable';
    authoritative: false;
    note: string;
    items: Array<{ id: string; version: string; title: string; content: string; tags: string[]; confidence: number }>;
  };
  journalStatus: 'recorded' | 'failed';
};

export interface AutonomyStatus {
  state: 'disabled' | 'starting' | 'monitoring' | 'degraded' | 'stopped';
  cycleInProgress: boolean;
  registeredMarkets: number;
  verifiedMarkets: number;
  monitoredTimeframes: Timeframe[];
  analysesPersisted: number;
  signalsPublished: number;
  outcomesEvaluated: number;
  signalsCompleted: number;
  lastCycleAt: string | null;
  lastAnalysisAt: string | null;
  lastError: string | null;
}

export async function fetchAutonomyStatus(): Promise<AutonomyStatus> {
  return authenticatedBackendRequest<AutonomyStatus>('/api/v1/autonomy/status');
}

export async function requestBackendDecision(symbol: string, timeframe: Timeframe, candles: Candle[], seriesRevision: number, candlesByTimeframe?: Partial<Record<'1h' | '4h' | '1d', Candle[]>>): Promise<BackendDecision> {
  const payload = await authenticatedBackendRequest<{
    decision: { result: TradeDecision };
    seriesRevision: number;
    candleTime: number;
    researchContext: BackendDecision['researchContext'];
    journalStatus: BackendDecision['journalStatus'];
  }>('/api/v1/decisions/analyze', {
    method: 'POST',
    body: JSON.stringify({ symbol, timeframe, candles, seriesRevision, candlesByTimeframe }),
  });
  const decision = payload.decision.result;
  if (!decision) throw new Error('The decision service returned an incomplete decision result.');
  return {
    ...decision,
    seriesRevision: payload.seriesRevision,
    candleTime: payload.candleTime,
    researchContext: payload.researchContext,
    journalStatus: payload.journalStatus,
  };
}

export type TradingSignalStatus = 'detected' | 'confirmed' | 'active' | 'invalidated' | 'expired' | 'outcome_recorded';
export interface TradingSignalRecord {
  id: string;
  symbol: string;
  asset_class: MarketType;
  timeframe: Timeframe;
  direction: 'BUY' | 'SELL';
  status: TradingSignalStatus;
  signal_time: string;
  reference_price: number;
  entry_level: number | null;
  invalidation_level: number | null;
  targets: Array<{ price: number }>;
  expires_at: string;
  confidence_score: number;
  confidence_label: 'confidence score';
  strategy_version: string;
  evidence: Array<{ source: string; explanation: string; score?: number }>;
  contradictions: string[];
}

export interface SignalLifecycleEvent {
  from_state: TradingSignalStatus | null;
  to_state: TradingSignalStatus;
  reason: string;
  occurred_at: string;
}

export interface SignalOutcomeObservation {
  observed_candle_time: string;
  observed_price: number;
  max_favourable_pct: number;
  max_adverse_pct: number;
  move_pct: number;
  invalidation_reached: boolean;
  target_reached: boolean;
  completed: boolean;
  terminal_reason?: 'invalidation' | 'target' | 'horizon' | null;
  data_provider: string;
  dataset_id: string;
}

export async function fetchTradingSignals(query: {
  status?: TradingSignalStatus;
  symbol?: string;
  timeframe?: Timeframe;
  limit?: number;
  offset?: number;
} = {}): Promise<{ signals: TradingSignalRecord[]; count: number; limit: number; offset: number }> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value !== undefined) params.set(key, String(value));
  const suffix = params.size ? `?${params.toString()}` : '';
  return authenticatedBackendRequest(`/api/v1/signals${suffix}`);
}

export async function fetchTradingSignal(id: string): Promise<{ signal: TradingSignalRecord; history: SignalLifecycleEvent[]; outcomes: SignalOutcomeObservation[] }> {
  return authenticatedBackendRequest(`/api/v1/signals/${encodeURIComponent(id)}`);
}

export interface MarketOpportunity {
  id: string;
  symbol: string;
  assetClass: MarketType;
  timeframe: Timeframe;
  candleTime: string;
  expiresAt: string;
  provider: string;
  datasetId: string;
  decision: {
    action: 'BUY' | 'SELL' | 'NO_TRADE';
    confidence: number;
    strategy: string;
    explanation: string;
  };
  opportunity: {
    direction: 'BUY' | 'SELL';
    status: 'WATCHING' | 'TRIGGERED';
    entryZone: { low: number; high: number };
    entry: number;
    trigger: { kind: string; level: number };
    triggerConfirmed: boolean;
    thesisInvalidation: number;
    protectiveStop: number;
    targets: Array<{ price: number }>;
    grossRiskReward: number;
    netRiskReward?: number;
    blockers: string[];
  };
}

export async function fetchMarketOpportunities(query: {
  symbol?: string;
  timeframe?: Timeframe;
  assetClass?: MarketType;
  status?: 'WATCHING' | 'TRIGGERED';
  limit?: number;
} = {}): Promise<{ opportunities: MarketOpportunity[]; count: number; asOf: string }> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value !== undefined) params.set(key, String(value));
  const suffix = params.size ? `?${params.toString()}` : '';
  return authenticatedBackendRequest(`/api/v1/opportunities${suffix}`);
}

export async function requestMLPrediction(pair: string, timeframe: Timeframe): Promise<MLPrediction> {
  return authenticatedBackendRequest<MLPrediction>('/api/v1/ml/predict', {
    method: 'POST',
    body: JSON.stringify({ pair, timeframe }),
  });
}

export interface PaperPosition {
  id: string;
  symbol: string;
  side: 'buy' | 'sell';
  quantity: number;
  entryPrice: number;
  requestedEntryPrice?: number;
  confidenceAtEntry?: number;
  engineVersions?: Record<string, string>;
  entryFee: number;
  stopLoss?: number;
  takeProfit?: number;
  status: 'open' | 'closed';
  openedAt: string;
  closedAt?: string;
}

export interface PaperTrade {
  id: string;
  orderId?: string;
  symbol: string;
  side: 'buy' | 'sell';
  quantity: number;
  entryPrice: number;
  exitPrice: number;
  realizedPnl: number;
  maeR: number | null;
  mfeR: number | null;
  openedAt: string;
  closedAt: string;
  positionId: string;
  fees: number;
  entryFee: number;
  exitFee: number;
  slippage: number;
  entrySlippage: number;
  exitSlippage: number;
  spread?: number;
  entrySpread?: number;
  exitSpread?: number;
  exitReason: string;
  executionVersion: string;
  engineVersions: Record<string, string>;
}

export interface ChartPaperTrade extends PaperTrade {
  positionId: string;
  orderId?: string;
  side: 'buy' | 'sell';
  quantity: number;
  fees: number;
  slippage: number;
  exitPrice: number;
  entryPrice: number;
  requestedEntryPrice?: number;
  confidenceAtEntry?: number;
  realizedPnl: number;
  exitReason: string;
  executionVersion: string;
}

export interface PaperAccount {
  accountId: string;
  cash: number;
  positions: PaperPosition[];
  trades: PaperTrade[];
}

export interface MarketDataResponse {
  symbol: string;
  timeframe: Timeframe;
  candles: Candle[];
  fetchedAt: number;
  stale: boolean;
  trendSnapshot: TrendSnapshot;
  identity: MarketDataIdentity;
  dataset: { id: string; provider: MarketDataProvider; sourceInstrument: string; quoteCurrency: string; timeframe: Timeframe; startTimestamp: number | null; endTimestamp: number | null; dataVersion: string };
  marketDataStatus: 'LIVE' | 'DELAYED' | 'END_OF_DAY' | 'HISTORICAL' | 'MARKET CLOSED' | 'OFFLINE';
  marketDataMode: 'live-stream' | 'rest' | 'end-of-day' | 'historical';
  lastUpdateAt: number | null;
  provenance: { provider: MarketDataProvider; sourceInstrument: string; datasetId: string; dataVersion: string };
}

export async function downloadPersonalDataExport(): Promise<Blob> {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) throw new Error('Authentication required.');
  const response = await fetch('/api/v1/me/export', { headers: { Authorization: `Bearer ${session.access_token}` } });
  const { raw, payload } = await readJsonSafe<{ error?: string }>(response);
  if (!response.ok) {
    if (payload?.error) throw new Error(payload.error);
    if (!raw || [502, 503, 504].includes(response.status)) throw new Error('Personal data export is unavailable. Please retry later.');
    throw new Error(`Export request failed (${response.status}).`);
  }
  if (!raw) throw new Error('The export returned an empty response.');
  return new Blob([raw], { type: 'application/json' });
}

export interface EventBlackout {
  id: string;
  title: string;
  impact: 'low' | 'medium' | 'high';
  asset_classes: string[];
  starts_at: string;
  ends_at: string;
  active?: boolean;
  created_at?: string;
  cancelled_at?: string | null;
}

export interface NewsItem {
  id: string;
  provider: string;
  title: string;
  summary: string;
  symbols: string[];
  published_at: string | null;
  ingested_at: string;
}

export interface CalendarEvent extends EventBlackout {
  source: 'manual' | 'provider';
}

export async function fetchNewsItems(symbol?: string): Promise<{ items: NewsItem[]; availability: 'unverified' | 'available' | 'unavailable'; asOf: string }> {
  const query = new URLSearchParams();
  if (symbol) query.set('symbol', symbol);
  return authenticatedBackendRequest(`/api/v1/news/items?${query}`);
}

export async function fetchCalendarEvents(): Promise<{ events: CalendarEvent[]; availability: 'unverified' | 'available' | 'unavailable'; asOf: string }> {
  return authenticatedBackendRequest('/api/v1/calendar/events');
}

export async function fetchNewsProviderStatus(): Promise<{ news: Array<{ provider: string; availability: 'unverified' | 'available' | 'unavailable'; checkedAt: string | null }>; calendar: Array<{ provider: string; availability: 'unverified' | 'available' | 'unavailable'; checkedAt: string | null }> }> {
  return authenticatedBackendRequest('/api/v1/news/status');
}

export async function fetchActiveEventBlackouts(): Promise<EventBlackout[]> {
  const result = await authenticatedBackendRequest<{ events: EventBlackout[] }>('/api/v1/events/active');
  return result.events;
}

export async function fetchAdminEventBlackouts(): Promise<EventBlackout[]> {
  const result = await authenticatedBackendRequest<{ events: EventBlackout[] }>('/api/v1/admin/event-blackouts');
  return result.events;
}

export interface AdminHealthTile {
  status: 'ok' | 'degraded' | 'down' | 'unverified';
  reason: string;
  checkedAt: string;
}

export interface AdminOverview {
  environment: 'test' | 'production';
  generatedAt: string;
  refreshIntervalMs: number;
  schema: AdminHealthTile & { missing: string[] };
  ledger: {
    hashChain: AdminHealthTile & { checkedAccounts: number; brokenAccounts: number; checkedRows: number };
    accounting: AdminHealthTile & { checkedAccounts: number; brokenAccounts: number };
  };
  scheduler: AdminHealthTile & { state: 'stopped' | 'starting' | 'running' | 'paused' | 'degraded' | 'blocked' | 'failed'; enabled: boolean; entriesEnabled: boolean; running: boolean; cycleInProgress: boolean; lastCycleAt: string | null; activeLeaseCount: number; leaseContentionCount: number; leaseClaimFailureCount: number; leaseRenewalFailureCount: number; lastBoundaries: Record<string, number>; nextScheduledAt: string | null; lastError: string | null };
  providers: Array<AdminHealthTile & { provider: 'Massive' | 'Twelve Data'; backoffUntil: string | null; last429At: string | null }>;
  feeds: Array<AdminHealthTile & { feed: 'Twelve Data'; subscribedSymbols: number; connectedClients: number; droppedUpdates: number; reconnects: number; gaps: number; lastTickAgeMs: number | null }>;
  freshness: Array<{ symbol: string; timeframe: string; status: AdminHealthTile['status']; reason: string; checkedAt: string; newestClosedCandleAt: string | null; ageMs: number | null }>;
  autopilot: AdminHealthTile & { enrolledAccounts: number; pausedAccounts: number; pausedReasons: string[]; symbolsInUse: number; symbolCap: number };
  auditDenials24h: AdminHealthTile & { count: number };
}

export async function fetchAdminOverview(): Promise<AdminOverview> {
  return authenticatedBackendRequest<AdminOverview>('/api/v1/admin/overview');
}

export async function requestFullLedgerReverification(reason: string): Promise<void> {
  await authenticatedBackendRequest('/api/v1/admin/overview/ledger/reverify', { method: 'POST', body: JSON.stringify({ reason }) });
}

export async function createEventBlackout(input: { title: string; impact: EventBlackout['impact']; assetClasses: string[]; startsAt: string; endsAt: string }): Promise<string> {
  const result = await authenticatedBackendRequest<{ id: string }>('/api/v1/admin/event-blackouts', { method: 'POST', body: JSON.stringify(input) });
  return result.id;
}

export async function cancelEventBlackout(id: string): Promise<void> {
  await authenticatedBackendRequest(`/api/v1/admin/event-blackouts/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
}

export interface MarketAvailabilityRecord {
  symbol: string;
  provider: MarketDataProvider | 'unsupported';
  sourceInstrument: string;
  status: 'verified' | 'partially_verified' | 'unverified' | 'unavailable' | 'stale' | 'error';
  checkedAt: number | null;
  reason?: string;
  timeframes?: Array<{
    timeframe: Timeframe;
    status: 'verified' | 'partially_verified' | 'unverified' | 'unavailable' | 'stale' | 'error';
    testType?: 'provider_probe' | 'chart_request';
    environment?: 'test' | 'production';
    checkedAt?: number;
    candleCount?: number;
    closedCandleCount?: number;
    latestClosedCandleAt?: string | null;
    ageMs?: number | null;
    errorCategory?: string;
    reason?: string;
  }>;
}

export async function fetchMarketAvailability(admin = false): Promise<MarketAvailabilityRecord[]> {
  const path = admin ? '/api/v1/admin/markets/availability' : '/api/v1/market/availability';
  const payload = await authenticatedBackendRequest<{ markets: MarketAvailabilityRecord[] }>(path);
  return payload.markets;
}

export async function fetchBinanceUsMarkets(): Promise<import('./types').Market[]> {
  const payload = await authenticatedBackendRequest<{ markets: import('./types').Market[] }>('/api/v1/market/binance-us/symbols');
  return payload.markets;
}

export async function probeMarkets(symbol: string): Promise<MarketAvailabilityRecord[]> {
  const payload = await authenticatedBackendRequest<{ markets: MarketAvailabilityRecord[] }>('/api/v1/admin/markets/probe', { method: 'POST', body: JSON.stringify({ symbol }) });
  return payload.markets;
}

export interface MarketAccessRestriction {
  symbol: string;
  blocked: boolean;
  reason: string;
  updated_at: string;
}

export async function fetchMarketAccessRestrictions(): Promise<MarketAccessRestriction[]> {
  const payload = await authenticatedBackendRequest<{ restrictions: MarketAccessRestriction[] }>('/api/v1/admin/markets/restrictions');
  return payload.restrictions;
}

export async function updateMarketAccessRestriction(symbol: string, blocked: boolean, reason: string): Promise<void> {
  await authenticatedBackendRequest('/api/v1/admin/markets/restrictions', {
    method: 'PUT',
    body: JSON.stringify({ symbol, blocked, reason }),
  });
}

export async function fetchCanonicalMarketData(symbol: string, timeframe: Timeframe, limit = 1000): Promise<MarketDataResponse> {
  const query = new URLSearchParams({ timeframe, limit: String(limit) });
  return authenticatedBackendRequest<MarketDataResponse>(`/api/v1/market/candles/${encodeURIComponent(symbol)}?${query}`);
}

// These controls mirror the validated, server-executed paper replay request.
export interface BacktestSettings {
  symbol: string; timeframe: '15m'; initialEquity: number; riskPercent: number; feeRate: number; slippageRate: number;
  minTargetR: number; timeStopBars: number; minimumTradesForStats: number;
}
export interface BacktestRequest extends Omit<BacktestSettings, 'symbol' | 'minTargetR' | 'minimumTradesForStats'> {
  strategy: 'trend-pullback'; symbol: string; start: string; end: string;
  // Avoid the extra seeded research replay unless explicitly requested.
  stopAtrMultiple: number; targetR: number; trailingStopEnabled: boolean; randomBaseline?: boolean;
}
export interface BacktestTrade {
  positionId: string; planId: string; symbol: string; entryTime: number; exitTime: number; entryPrice: number; exitPrice: number;
  quantity: number; barsHeld: number; fees: number; slippage: number; spread: number; pnlAfterCosts: number; rMultipleAfterCosts: number;
  maeR: number | null; mfeR: number | null; exitReason: string;
  exits: Array<{ time: number; price: number; quantity: number; fees: number; slippage: number; spread: number; pnlAfterCosts: number; reason: string }>;
}
export interface BacktestResult {
  datasetId: string; configHash: string; engineVersions: Record<string, string>; barsProcessed: number;
  assumptions: { decisionTimeframe: '15m'; executionTimeframe: '1m'; minimumConfidence: number; minimumRiskReward: number; verifiedCandleClosureRequired: true; entryPriceMethod: string; feeRate: number; slippageRate: number;
    initialEquity: number; riskPercent: number; sizingRule: string; spread?: { type: 'absolute' | 'fractional'; value: number }; stopAtrMultiple: number; targetR: number;
    trailingStopEnabled: boolean; breakEvenR: number; trailStartR: number; trailingAtrMultiple: number;
    timeStopBars: number; minimumTimeStopProgressR: number };
  trades: BacktestTrade[]; openPositions: Array<{ position: { id: string; planId: string; symbol: string; side: string; entryPrice: number;
    quantity: number; stopLoss: number; takeProfit: number; entryFee: number; entrySlippage: number; entrySpread?: number; openedAt: string }; exits: BacktestTrade['exits'] }>;
  equityCurve: Array<{ barIndex: number; time: number; balance: number; equity: number | null; unrealizedPnl: number | null; missingMarkSymbols: string[] }>;
  finalPlans: Array<{ id: string; status: string; invalidation: number; targets: Array<{ price: number; fractionOfPosition: number }>;
    lastReason?: string; thesis: string }>;
  shadowSignals: Array<{ barIndex: number; planId: string; reason: string }>;
  source: { provider: string; sourceInstrument: string; dataHash: string; codeRevision: string; range: { start: number; end: number };
    coverage: Record<string, { start: number; end: number; bars: number; warmupBars: number; gaps: number; flatBars: number; volumeProvided: boolean }>;
    barsTested: number; priceCandles: Candle[] };
  randomBaseline?: { runs: number; returnPct: number | null; maxDrawdownPct: number | null; positionsPerRun: number | null; unavailableReason: string | null };
}
export interface BacktestRun {
  id: string; request: BacktestRequest; status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'; progress: number;
  result: BacktestResult | null; error_code: string | null; created_at: string; started_at: string | null; finished_at: string | null; updated_at: string;
}

// Load server-selected per-run defaults rather than hardcoding provider costs or risk settings in the browser.
export async function fetchBacktestSettings(symbol: string): Promise<BacktestSettings> {
  return authenticatedBackendRequest<BacktestSettings>(`/api/v1/backtests/defaults/${encodeURIComponent(symbol)}`);
}
export async function createBacktestRun(input: BacktestRequest): Promise<{ id: string; status: 'queued' }> {
  return authenticatedBackendRequest<{ id: string; status: 'queued' }>('/api/v1/backtests', { method: 'POST', body: JSON.stringify(input) });
}
export async function fetchBacktestRun(id: string): Promise<BacktestRun> {
  return authenticatedBackendRequest<BacktestRun>(`/api/v1/backtests/${encodeURIComponent(id)}`);
}
// Load saved caller-owned runs for the tester's run comparison view.
export async function fetchBacktestRuns(): Promise<BacktestRun[]> {
  const response = await authenticatedBackendRequest<{ runs: BacktestRun[] }>('/api/v1/backtests');
  return response.runs;
}
export async function cancelBacktestRun(id: string): Promise<{ id: string; status: string }> {
  return authenticatedBackendRequest<{ id: string; status: string }>(`/api/v1/backtests/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
}

export async function fetchPaperAccount(): Promise<PaperAccount> {
  return authenticatedBackendRequest<PaperAccount>('/api/v1/paper/positions');
}

export async function closePaperPosition(symbol: string): Promise<PaperTrade> {
  const { trade } = await authenticatedBackendRequest<{ trade: PaperTrade }>('/api/v1/paper/close', {
    method: 'POST',
    body: JSON.stringify({ symbol }),
  });
  return trade;
}

export interface TraderPlan {
  id: string; symbol: string; side: 'long' | 'short'; setupType: string; htfBias: string;
  zone: { low: number; high: number }; trigger: { kind: string; level?: number };
  invalidation: number; targets: Array<{ price: number; fractionOfPosition: number }>;
  minRR: number; expiresAtBar: number; thesis: string; falsification: string;
  grade: string; status: string; createdAt: string; updatedAt: string; datasetId: string; lastReason?: string; activeEventIds?: string[];
}

export interface TraderOverview {
  cash: number; startingEquity: number; equity: number; unrealizedPnl: number; drawdownPct: number;
  openRiskCash: number; heatPct: number; dailyPnl: number; weeklyPnl: number;
  grossExposurePct: number;
  riskLimits: { dailyLossStopPct: number; maxDrawdownPct: number; maxGrossExposurePct: number; maxPortfolioHeatPct: number; riskPerTradePct: number; minRewardRisk: number };
  dailyLossLimitPct: number; weeklyLossLimitPct: number; staleSymbols: string[];
  ledgerStatus: 'verified' | 'broken' | 'unavailable';
  reconciliation: { ok: boolean; actualEquity: number; expectedEquity: number; difference: number };
  positions: Array<PaperPosition & { currentPrice: number; unrealizedPnl: number; rMultiple: number }>;
  recentTrades: PaperTrade[];
}

export async function fetchTraderPlans(): Promise<TraderPlan[]> {
  const result = await authenticatedBackendRequest<{ plans: TraderPlan[] }>('/api/v1/trader/plans');
  return result.plans;
}

export async function fetchTraderOverview(): Promise<TraderOverview> {
  return authenticatedBackendRequest<TraderOverview>('/api/v1/trader/overview');
}

export async function refreshTraderPlans(): Promise<{ plans: TraderPlan[]; watchlist: Array<{ bias: string; regime: string; keyLevels: number[]; qualityScore: number; reason: string }>; count: number }> {
  return authenticatedBackendRequest('/api/v1/trader/plans/refresh', { method: 'POST' });
}

export interface TraderAutopilotSettings {
  enabled: boolean;
  symbols: string[];
  pausedReason: string | null;
  lastRunAt: string | null;
  availableSymbols: string[];
  maxSymbolsPerUser: number;
  marketReadiness: Array<{ symbol: string; state: 'Ready' | 'Not ready'; reason: string | null; checkedAt: number | null }>;
  diagnostics: { lastGateBlocks: Record<string, { reason: string; cycleAt: string }> };
}

export type TraderAutopilotUpdateResult = Pick<TraderAutopilotSettings, 'enabled' | 'symbols' | 'pausedReason' | 'lastRunAt' | 'marketReadiness'>;

export interface BackendHealth {
  schema: { ok: boolean; missing: string[]; failure?: 'configuration' | 'access' | 'schema' | 'connection' };
}
export async function fetchBackendHealth(): Promise<BackendHealth> {
  return authenticatedBackendRequest<BackendHealth>('/api/v1/me/health');
}

export interface TraderAutopilotRunResult {
  queued: true;
}

export type BotActionState =
  | 'OFFLINE' | 'DISABLED' | 'INITIALIZING' | 'MONITORING' | 'ANALYZING' | 'NO_SETUP'
  | 'PLAN_CREATED' | 'WAITING_FOR_TRIGGER' | 'TRIGGER_CONFIRMED' | 'RISK_REJECTED'
  | 'READY_FOR_PAPER_EXECUTION' | 'PAPER_ORDER_PENDING' | 'PAPER_BUY' | 'PAPER_SELL'
  | 'POSITION_OPEN' | 'PAUSED' | 'ERROR';

export interface BotStatus {
  action: BotActionState;
  selectedSymbol: string;
  assetClass: MarketType | null;
  settlementCurrency: string | null;
  timeframe: Timeframe;
  botEnabled: boolean;
  shadowMode: boolean;
  scheduler: {
    running: boolean;
    cycleInProgress: boolean;
    lastCycleAt: string | null;
    nextScheduledAt: string | null;
    schedulerIssue: boolean;
  };
  enrollment: { enabled: boolean; symbols: string[]; pausedReason: string | null; lastRunAt: string | null } | null;
  data: {
    providerSupported: boolean;
    provider: string | null;
    sourceInstrument: string | null;
    status: 'verified' | 'partially_verified' | 'unverified' | 'unavailable' | 'stale' | 'error' | 'unsupported';
    checkedAt: number | null;
    reason: string | null;
    sessionOpen: boolean;
    sessionReason: string;
  };
  analysis: { state: 'NOT_RUN' | 'NO_SETUP' | 'PLAN_AVAILABLE'; marketBias: 'BUY' | 'SELL' | 'NEUTRAL' | 'UNKNOWN' };
  plan: {
    id: string; symbol: string; side: 'long' | 'short'; status: string; htfBias: string;
    triggerTimeframe: Timeframe | null; triggerLevel: number | null; invalidation: number; targets: number[];
    lastReason: string | null; createdAt: string; updatedAt: string;
  } | null;
  trigger: { state: 'NONE' | 'WAITING' | 'CONFIRMED'; reason: string | null };
  risk: { state: 'NOT_EVALUATED' | 'REJECTED' | 'APPROVED'; reason: string | null };
  execution: {
    finalAction: 'NONE' | 'BUY' | 'SELL';
    orderStatus: 'NONE' | 'PENDING' | 'FILLED';
    orderSide: 'buy' | 'sell' | null;
    positionStatus: 'NONE' | 'OPEN';
    positionSide: 'buy' | 'sell' | null;
    positionEntry: number | null;
    positionQuantity: number | null;
  };
  ledger: 'verified' | 'broken' | 'unavailable';
  lastProcessedCandleAt: string | null;
  lastClosedTradeAt: string | null;
  closedTradeCount: number;
  blockingReason: string | null;
  updatedAt: string;
}

export async function fetchBotStatus(symbol: string, timeframe: Timeframe): Promise<BotStatus> {
  const query = new URLSearchParams({ symbol, timeframe });
  const payload = await authenticatedBackendRequest<{ status: BotStatus }>(`/api/v1/trader/bot-status?${query}`);
  return payload.status;
}

export async function fetchTraderAutopilot(): Promise<TraderAutopilotSettings> {
  return authenticatedBackendRequest('/api/v1/trader/autopilot');
}

export async function updateTraderAutopilot(settings: Pick<TraderAutopilotSettings, 'enabled' | 'symbols'>): Promise<TraderAutopilotUpdateResult> {
  return authenticatedBackendRequest<TraderAutopilotUpdateResult>('/api/v1/trader/autopilot', { method: 'PUT', body: JSON.stringify(settings) });
}

export async function resumeTraderAutopilot(): Promise<{ pausedReason: string | null }> {
  return authenticatedBackendRequest('/api/v1/trader/autopilot/resume', { method: 'POST', body: JSON.stringify({}) });
}

export async function runTraderAutopilotNow(): Promise<TraderAutopilotRunResult> {
  return authenticatedBackendRequest('/api/v1/trader/autopilot/run', { method: 'POST' });
}

export async function fetchTraderHistory<T>(kind: 'journal' | 'reviews' | 'events' | 'orders'): Promise<T[]> {
  const key = { journal: 'entries', reviews: 'reviews', events: 'events', orders: 'orders' }[kind];
  const result = await authenticatedBackendRequest<Record<string, T[]>>(`/api/v1/trader/${kind}?limit=20`);
  return result[key] ?? [];
}


export interface AdminMLLifecycleResult {
  ok?: boolean;
  version?: string;
  symbol?: string;
  timeframe?: Timeframe;
  reason?: string;
  action?: 'approve' | 'rollback';
  activated?: boolean;
  metrics?: unknown;
  costEvidence?: { feeRatePerSide: number; spreadRateRoundTrip: number; slippageRatePerSide: number; source: string };
  blockers?: string[];
  error?: string;
}

export async function retrainAdminMLModel(symbol: string, timeframe: Timeframe, reason: string, confirmCostAssumptions: boolean): Promise<AdminMLLifecycleResult> {
  return authenticatedBackendRequest<AdminMLLifecycleResult>('/api/v1/admin/ml/models/' + encodeURIComponent(symbol) + '/' + encodeURIComponent(timeframe) + '/retrain', {
    method: 'POST', body: JSON.stringify({ reason, confirmCostAssumptions }),
  });
}

export async function approveAdminMLModel(symbol: string, timeframe: Timeframe, version: string, reason: string): Promise<AdminMLLifecycleResult> {
  return authenticatedBackendRequest<AdminMLLifecycleResult>('/api/v1/admin/ml/models/' + encodeURIComponent(symbol) + '/' + encodeURIComponent(timeframe) + '/' + encodeURIComponent(version) + '/approve', {
    method: 'POST', body: JSON.stringify({ reason }),
  });
}

export async function rollbackAdminMLModel(symbol: string, timeframe: Timeframe, reason: string): Promise<AdminMLLifecycleResult> {
  return authenticatedBackendRequest<AdminMLLifecycleResult>('/api/v1/admin/ml/models/' + encodeURIComponent(symbol) + '/' + encodeURIComponent(timeframe) + '/rollback', {
    method: 'POST', body: JSON.stringify({ reason }),
  });
}

export interface AdminMLModelEvidence {
  version: string;
  trainedAt: string;
  dataRange: { start: number; end: number };
  trainingDatasetId: string;
  edgeStatus: string;
  calibrated: boolean;
  calibrationMethod: string | null;
  calibrationSamples: number | null;
  testMetrics: {
    accuracy: number | null;
    macroF1: number | null;
    samples: number | null;
    brierScore: number | null;
    logLoss: number | null;
    expectedNetReturnPct: number | null;
    expectedNetReturnSamples: number | null;
    regimeMetrics: Record<string, { samples: number; accuracy: number; macroF1: number; balancedAccuracy: number; brierScore: number; logLoss: number }>;
    baselineComparison: unknown;
    majorityBaselineComparison: unknown;
  };
  costAssumptions: {
    feeRatePerSide?: number;
    spreadRateRoundTrip?: number;
    slippageRatePerSide?: number;
    source?: string;
    status?: string;
  } | null;
  approval: { approved: boolean; blockers: string[] };
}

export interface AdminMLModelStatus {
  symbol: string;
  timeframe: Timeframe;
  horizon: number;
  activeDeployment: { version: string; action: 'approve' | 'rollback'; deployedAt: string; reason: string } | null;
  activeModel: AdminMLModelEvidence | null;
  latestCandidate: AdminMLModelEvidence | null;
  candidates: AdminMLModelEvidence[];
  history: Array<{ id: number; version: string; action: 'approve' | 'rollback'; reason: string; actorId: string; occurredAt: string }>;
  generatedAt: string;
}

export async function fetchAdminMLModelStatus(symbol: string, timeframe: Timeframe): Promise<AdminMLModelStatus> {
  return authenticatedBackendRequest<AdminMLModelStatus>(
    '/api/v1/admin/ml/models/' + encodeURIComponent(symbol) + '/' + encodeURIComponent(timeframe) + '/status',
  );
}
