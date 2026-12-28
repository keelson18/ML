// Report calculations use only completed position-level replay trades and bar-level equity marks.
import type { BacktestRequest, BacktestResult } from '../../lib/backend-api';

export interface BacktestReport {
  endingEquity: number | null; netReturn: number | null; buyHoldReturn: number | null;
  maxDrawdown: number | null; maxDrawdownCash: number | null; buyHoldDrawdown: number | null; tradeCount: number; wins: number; losses: number;
  winRate: number | null; averageWin: number | null; averageLoss: number | null; expectancyR: number | null;
  profitFactor: number | null; exposurePct: number | null; totalCosts: number; grossProfit: number; grossLoss: number;
  recoveryFactor: number | null; expectedPayoff: number | null; openPositions: number; longTrades: number; shortTrades: number;
  largestWin: number | null; largestLoss: number | null; maxWinStreak: number; maxLossStreak: number;
  averageHoldingBars: number | null; byHour: Array<{ label: string; trades: number; netPnl: number }>;
  byWeekday: Array<{ label: string; trades: number; netPnl: number }>;
  byMonth: Array<{ label: string; trades: number; netPnl: number }>;
  equity: Array<{ time: number; balance: number; equity: number | null; buyHold: number; drawdown: number | null }>;
}

// Spreadsheet formula-leading characters are neutralized before CSV quoting.
export function safeBacktestCsvCell(value: string | number): string {
  const raw = String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replaceAll('"', '""')}"`;
}

function drawdown(values: number[]): number | null {
  let peak = Number.NEGATIVE_INFINITY;
  let maximum = 0;
  for (const value of values) {
    peak = Math.max(peak, value);
    if (peak > 0) maximum = Math.max(maximum, (peak - value) / peak);
  }
  return values.length ? maximum : null;
}
function drawdownCash(values: number[]): number | null {
  let peak = Number.NEGATIVE_INFINITY; let maximum = 0;
  for (const value of values) { peak = Math.max(peak, value); maximum = Math.max(maximum, peak - value); }
  return values.length ? maximum : null;
}

function groupedTrades(result: BacktestResult, keyFor: (time: Date) => string): Array<{ label: string; trades: number; netPnl: number }> {
  const groups = new Map<string, { trades: number; netPnl: number }>();
  for (const trade of result.trades) {
    const label = keyFor(new Date(trade.entryTime * 1000));
    const group = groups.get(label) ?? { trades: 0, netPnl: 0 };
    group.trades += 1; group.netPnl += trade.pnlAfterCosts; groups.set(label, group);
  }
  return [...groups.entries()].sort(([left], [right]) => left.localeCompare(right))
    .map(([label, group]) => ({ label, ...group }));
}

// Keep formulas centralized so the Results and Graph tabs cannot report different values.
export function buildBacktestReport(result: BacktestResult, request: BacktestRequest): BacktestReport {
  const completed = result.trades;
  const equityValues = [request.initialEquity, ...result.equityCurve.flatMap((point) => point.equity !== null ? [point.equity] : [])];
  const endingEquity = result.equityCurve.at(-1)?.equity ?? null;
  const initial = request.initialEquity;
  const candles = result.source.priceCandles;
  const firstPrice = candles[0]?.close; const firstTime = candles[0]?.time;
  const feeFactor = (1 + request.slippageRate) * (1 + request.feeRate);
  const exitFactor = (1 - request.slippageRate) * (1 - request.feeRate);
  const spreadAssumption = result.assumptions?.spread;
  const spreadRateAt = (price: number) => spreadAssumption?.type === 'absolute'
    ? spreadAssumption.value / price : spreadAssumption?.value ?? 0;
  const buyHoldEntryPrice = firstPrice ? firstPrice * (1 + spreadRateAt(firstPrice) / 2) : 0;
  const buyHoldQuantity = firstPrice && firstTime !== undefined ? initial / (buyHoldEntryPrice * feeFactor) : 0;
  let equityPeak = initial;
  let priceIndex = 0;
  const equity = result.equityCurve.map((point) => {
    while (priceIndex + 1 < candles.length && candles[priceIndex + 1]!.time <= point.time) priceIndex += 1;
    const close = candles[priceIndex]?.time <= point.time ? candles[priceIndex]!.close : undefined;
    const buyHold = close === undefined ? null : buyHoldQuantity * close * (1 - spreadRateAt(close) / 2) * exitFactor;
    if (point.equity !== null) equityPeak = Math.max(equityPeak, point.equity);
    return { time: point.time, balance: point.balance, equity: point.equity, buyHold,
      drawdown: point.equity === null || equityPeak <= 0 ? null : (equityPeak - point.equity) / equityPeak };
  }).filter((point): point is typeof point & { buyHold: number } => point.buyHold !== null);
  const buyHoldValues = equity.map((point) => point.buyHold);
  const wins = completed.filter((trade) => trade.pnlAfterCosts > 0);
  const losses = completed.filter((trade) => trade.pnlAfterCosts < 0);
  const grossProfit = completed.reduce((sum, trade) => sum + Math.max(0, trade.pnlAfterCosts + trade.fees + trade.slippage + (trade.spread ?? 0)), 0);
  const grossLoss = completed.reduce((sum, trade) => sum + Math.max(0, -(trade.pnlAfterCosts + trade.fees + trade.slippage + (trade.spread ?? 0))), 0);
  const maxDrawdown = drawdown(equityValues); const maxDrawdownCash = drawdownCash(equityValues);
  const positionsAt = (time: number) => completed.some((trade) => trade.entryTime < time && time <= trade.exitTime)
    || result.openPositions.some((item) => Date.parse(item.position.openedAt) / 1000 < time);
  const exposurePct = result.equityCurve.length
    ? result.equityCurve.filter((point) => positionsAt(point.time)).length / result.equityCurve.length * 100 : null;
  let maxWinStreak = 0; let maxLossStreak = 0; let winStreak = 0; let lossStreak = 0;
  for (const trade of completed) {
    winStreak = trade.pnlAfterCosts > 0 ? winStreak + 1 : 0;
    lossStreak = trade.pnlAfterCosts < 0 ? lossStreak + 1 : 0;
    maxWinStreak = Math.max(maxWinStreak, winStreak); maxLossStreak = Math.max(maxLossStreak, lossStreak);
  }
  const totalCosts = completed.reduce((sum, trade) => sum + trade.fees + trade.slippage + (trade.spread ?? 0), 0)
    + result.openPositions.reduce((sum, item) => sum + (item.position.entryFee ?? 0) + (item.position.entrySlippage ?? 0) + (item.position.entrySpread ?? 0), 0);
  return {
    endingEquity, netReturn: endingEquity === null ? null : endingEquity / initial - 1,
    buyHoldReturn: buyHoldValues.length ? buyHoldValues.at(-1)! / initial - 1 : null,
    maxDrawdown, maxDrawdownCash, buyHoldDrawdown: drawdown(buyHoldValues), tradeCount: completed.length, wins: wins.length, losses: losses.length,
    winRate: completed.length ? wins.length / completed.length : null,
    averageWin: wins.length ? wins.reduce((sum, trade) => sum + trade.pnlAfterCosts, 0) / wins.length : null,
    averageLoss: losses.length ? losses.reduce((sum, trade) => sum + trade.pnlAfterCosts, 0) / losses.length : null,
    expectancyR: completed.length ? completed.reduce((sum, trade) => sum + trade.rMultipleAfterCosts, 0) / completed.length : null,
    profitFactor: grossLoss > 0 ? grossProfit / grossLoss : null, exposurePct, totalCosts, grossProfit, grossLoss,
    recoveryFactor: maxDrawdownCash && maxDrawdownCash > 0 && endingEquity !== null ? (endingEquity - initial) / maxDrawdownCash : null,
    expectedPayoff: completed.length ? completed.reduce((sum, trade) => sum + trade.pnlAfterCosts, 0) / completed.length : null,
    openPositions: result.openPositions.length, longTrades: completed.filter((trade) => trade.quantity > 0).length,
    shortTrades: 0, largestWin: wins.length ? Math.max(...wins.map((trade) => trade.pnlAfterCosts)) : null,
    largestLoss: losses.length ? Math.min(...losses.map((trade) => trade.pnlAfterCosts)) : null,
    maxWinStreak, maxLossStreak,
    averageHoldingBars: completed.length ? completed.reduce((sum, trade) => sum + trade.barsHeld, 0) / completed.length : null,
    byHour: groupedTrades(result, (date) => `${String(date.getUTCHours()).padStart(2, '0')}:00 UTC`),
    byWeekday: groupedTrades(result, (date) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][date.getUTCDay()]!),
    byMonth: groupedTrades(result, (date) => `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`), equity,
  };
}

// A plain verdict communicates a next research step without claiming that a strategy is profitable.
export function backtestVerdict(report: BacktestReport, minimumTrades: number): { title: string; reasons: string[] } {
  if (report.tradeCount < minimumTrades) return { title: 'Too few trades', reasons: [`${report.tradeCount} completed trades; ${minimumTrades} are needed for the configured sample threshold.`] };
  if (report.netReturn === null || report.netReturn <= 0) return { title: 'Loses after costs', reasons: ['Net equity return is not positive after the selected fee and slippage assumptions.'] };
  if (report.buyHoldReturn !== null && report.netReturn <= report.buyHoldReturn) return { title: 'Does not beat buy-and-hold', reasons: ['Net strategy return did not exceed the same-period, cost-adjusted buy-and-hold reference.'] };
  return { title: 'Worth forward testing', reasons: ['This exploratory result met the configured sample threshold and exceeded the same-period reference. It is not a profitability claim.'] };
}
