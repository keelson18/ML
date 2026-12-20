export interface PerformanceSignal {
  id: string;
  symbol: string;
  asset_class: string;
  timeframe: string;
  direction: 'BUY' | 'SELL';
  status: string;
  strategy_version: string;
  signal_time: string;
  expires_at: string;
}

export interface PerformanceOutcome {
  signal_id: string;
  observed_candle_time: string;
  move_pct: number;
  target_reached: boolean;
  invalidation_reached: boolean;
  completed: boolean;
  terminal_reason: 'invalidation' | 'target' | 'horizon' | null;
}

export interface SignalPerformanceSummary {
  sampleSize: number;
  dateRange: { start: string | null; end: string | null };
  openSignals: number;
  terminalSignals: number;
  winCount: number;
  lossCount: number;
  winRate: number | null;
  averageMovePct: number;
  profitFactor: number | null;
  expectancyPct: number;
  maxDrawdownPct: number;
  averageTimeToOutcomeMinutes: number | null;
  invalidationCount: number;
  expiredCount: number;
  targetCount: number;
  outcomeDefinition: string;
}

function aggregate(outcomes: PerformanceOutcome[]): SignalPerformanceSummary {
  const completed = outcomes.filter((outcome) => outcome.completed);
  const winners = completed.filter((outcome) => outcome.move_pct > 0).map((outcome) => outcome.move_pct);
  const losers = completed.filter((outcome) => outcome.move_pct < 0).map((outcome) => outcome.move_pct);
  const positive = winners.reduce((sum, value) => sum + value, 0);
  const negativeMagnitude = losers.reduce((sum, value) => sum + Math.abs(value), 0);
  const moves = completed.map((outcome) => outcome.move_pct);
  let peak = 0;
  let equity = 0;
  let maxDrawdown = 0;
  for (const move of moves) {
    equity += move;
    peak = Math.max(peak, equity);
    maxDrawdown = Math.max(maxDrawdown, peak - equity);
  }
  const total = winners.length + losers.length;
  // profitFactor: gross profit / gross loss. null only when no completed trades.
  // When there are only winners and no losers, return null (undefined edge, not infinity).
  const profitFactor = total === 0 ? null : negativeMagnitude > 0 ? positive / negativeMagnitude : positive > 0 ? null : null;
  // dateRange from outcome candle times
  let start: string | null = null;
  let end: string | null = null;
  for (const outcome of completed) {
    if (start === null || outcome.observed_candle_time.localeCompare(start) < 0) start = outcome.observed_candle_time;
    if (end === null || outcome.observed_candle_time.localeCompare(end) > 0) end = outcome.observed_candle_time;
  }
  return {
    sampleSize: completed.length,
    dateRange: { start, end },
    openSignals: 0,
    terminalSignals: completed.length,
    winCount: winners.length,
    lossCount: losers.length,
    winRate: total ? winners.length / total : null,
    averageMovePct: moves.length ? moves.reduce((sum, value) => sum + value, 0) / moves.length : 0,
    profitFactor,
    expectancyPct: completed.length ? moves.reduce((sum, value) => sum + value, 0) / completed.length : 0,
    maxDrawdownPct: maxDrawdown,
    averageTimeToOutcomeMinutes: null,
    invalidationCount: completed.filter((outcome) => outcome.terminal_reason === 'invalidation').length,
    expiredCount: completed.filter((outcome) => outcome.terminal_reason === 'horizon').length,
    targetCount: completed.filter((outcome) => outcome.terminal_reason === 'target').length,
    outcomeDefinition: 'A completed signal is terminal when invalidation or target is reached, or the configured horizon expires. Win/loss uses observed move percentage; open signals are excluded.',
  };
}

export function summarizeSignalPerformance(
  signals: readonly PerformanceSignal[],
  outcomes: readonly PerformanceOutcome[],
): SignalPerformanceSummary {
  const completedBySignal = new Map<string, PerformanceOutcome[]>();
  for (const outcome of outcomes) {
    const rows = completedBySignal.get(outcome.signal_id) ?? [];
    rows.push(outcome);
    completedBySignal.set(outcome.signal_id, rows);
  }
  const terminalOutcomes: PerformanceOutcome[] = [];
  let openSignals = 0;
  let averageTimeTotal = 0;
  let averageTimeCount = 0;
  let start: string | null = null;
  let end: string | null = null;
  for (const signal of signals) {
    if (signal.status === 'active' || signal.status === 'detected' || signal.status === 'confirmed') openSignals += 1;
    if (start === null || signal.signal_time.localeCompare(start) < 0) start = signal.signal_time;
    if (end === null || signal.signal_time.localeCompare(end) > 0) end = signal.signal_time;
    const rows = [...(completedBySignal.get(signal.id) ?? [])].sort((left, right) =>
      left.observed_candle_time.localeCompare(right.observed_candle_time));
    const completed = rows.filter((row) => row.completed).at(-1);
    if (!completed) continue;
    terminalOutcomes.push(completed);
    const elapsed = Date.parse(completed.observed_candle_time) - Date.parse(signal.signal_time);
    if (Number.isFinite(elapsed) && elapsed >= 0) {
      averageTimeTotal += elapsed / 60_000;
      averageTimeCount += 1;
    }
  }
  const result = aggregate(terminalOutcomes);
  return {
    ...result,
    dateRange: { start, end },
    openSignals,
    terminalSignals: terminalOutcomes.length,
    averageTimeToOutcomeMinutes: averageTimeCount ? averageTimeTotal / averageTimeCount : null,
  };
}
