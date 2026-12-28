// Shared mark-to-market and stop-distance sizing calculations for paper and replay paths.
import type { PaperAccountState, PaperPosition, PaperTrade } from '../engines/paper-execution';
import type { Timeframe } from '../../../src/lib/types';
import { candleSeconds } from './candle-math';
import { resolveExecutionCostRates, resolveSpreadRate, traderConfig } from './config';
import { getCorrelationCluster } from './constants';
import type { TradePlan } from './types';

export function isLossStreakCooldownActive(input: {
  trades: PaperTrade[];
  closedPositionIds: ReadonlySet<string>;
  asOfMs: number;
  timeframe: Timeframe;
  limit?: number;
  cooldownBars?: number;
}): boolean {
  const closedPositions = new Map<string, { pnl: number; closedAt: number }>();
  for (const trade of input.trades) {
    const closedAt = Date.parse(trade.closedAt);
    if (!input.closedPositionIds.has(trade.positionId) || !Number.isFinite(closedAt) || closedAt > input.asOfMs) continue;
    const aggregate = closedPositions.get(trade.positionId) ?? { pnl: 0, closedAt };
    aggregate.pnl += trade.realizedPnl;
    aggregate.closedAt = Math.max(aggregate.closedAt, closedAt);
    closedPositions.set(trade.positionId, aggregate);
  }
  const latestFirst = [...closedPositions.entries()]
    .sort(([leftId, left], [rightId, right]) => right.closedAt - left.closedAt || leftId.localeCompare(rightId))
    .map(([, position]) => position);
  let consecutiveLosses = 0;
  for (const position of latestFirst) {
    if (position.pnl >= 0) break;
    consecutiveLosses += 1;
  }
  const lossLimit = input.limit ?? traderConfig.LOSS_STREAK_LIMIT;
  const cooldownBars = input.cooldownBars ?? traderConfig.LOSS_STREAK_COOLDOWN_BARS;
  if (consecutiveLosses < lossLimit) return false;
  const mostRecentLoss = latestFirst[0];
  const barSeconds = candleSeconds(input.timeframe, mostRecentLoss!.closedAt / 1000);
  return (input.asOfMs - mostRecentLoss!.closedAt) < cooldownBars * barSeconds * 1000;
}

export function lossStreakCooldownReason(input: Parameters<typeof isLossStreakCooldownActive>[0]): string | undefined {
  if (!isLossStreakCooldownActive(input)) return undefined;
  return `Consecutive-loss lockout active for ${traderConfig.LOSS_STREAK_COOLDOWN_BARS} ${input.timeframe} bars after ${traderConfig.LOSS_STREAK_LIMIT} losing closed positions.`;
}

export interface PositionSizingInput {
  equity: number;
  entry: number;
  invalidation: number;
  cash: number;
  grossExposure: number;
  symbolExposure: number;
  symbol?: string;
  feeRate?: number;
  slippageRate?: number;
  spreadRate?: number;
  riskPercent?: number;
  startingEquity?: number;
}

export interface PositionSizingResult {
  accepted: boolean;
  quantity: number;
  riskCash: number;
  perUnitRisk: number;
  reason?: string;
}

export function calculatePositionSize(input: PositionSizingInput): PositionSizingResult {
  const configuredCosts = input.symbol ? resolveExecutionCostRates(input.symbol) : { feeRatePerSide: traderConfig.FEE_RATE, slippageRatePerSide: traderConfig.SLIPPAGE_RATE };
  const feeRate = input.feeRate ?? configuredCosts.feeRatePerSide;
  const slippageRate = input.slippageRate ?? configuredCosts.slippageRatePerSide;
  const spreadRate = input.spreadRate ?? (input.symbol ? resolveSpreadRate(input.symbol, input.entry).spreadRate : 0);
  const validInputs = [input.equity, input.entry, input.invalidation, input.cash, input.grossExposure, input.symbolExposure, feeRate, slippageRate, spreadRate].every(Number.isFinite)
    && input.equity > 0 && input.entry > 0 && input.entry <= Number.MAX_SAFE_INTEGER
    && input.invalidation > 0 && input.invalidation <= Number.MAX_SAFE_INTEGER && input.invalidation < input.entry
    && input.cash >= 0 && input.grossExposure >= 0 && input.symbolExposure >= 0
    && feeRate >= 0 && feeRate < 1 && slippageRate >= 0 && slippageRate < 1 && spreadRate >= 0 && spreadRate < 1;
  if (!validInputs) {
    return { accepted: false, quantity: 0, riskCash: Number.isFinite(input.equity) ? input.equity * traderConfig.RISK_PER_TRADE_PCT / 100 : 0, perUnitRisk: Number.POSITIVE_INFINITY, reason: 'Invalid stop distance, price, account value, exposure, fee, or slippage input.' };
  }

  const halfSpread = spreadRate / 2;
  const entryFill = input.entry * (1 + slippageRate) * (1 + halfSpread);
  const stopFill = input.invalidation * (1 - slippageRate) * (1 - halfSpread);
  // Include both sides' execution costs in the risk budget, as the simulator
  // charges entry and exit fees and applies adverse slippage to each fill.
  const perUnitRisk = entryFill * (1 + feeRate) - stopFill * (1 - feeRate);
  // Per-run sizing overrides do not change the default used by paper accounts.
  const riskPercent = input.riskPercent ?? traderConfig.RISK_PER_TRADE_PCT;
  if (!Number.isFinite(riskPercent) || riskPercent <= 0 || riskPercent > 100) throw new Error('Risk percentage is outside the supported range.');
  const riskCash = input.equity * riskPercent / 100;
  if (!Number.isFinite(entryFill) || !Number.isFinite(stopFill) || !Number.isFinite(perUnitRisk) || perUnitRisk <= 0) {
    return { accepted: false, quantity: 0, riskCash, perUnitRisk, reason: 'Price or stop distance is outside the supported numeric range.' };
  }
  if (input.cash <= 0) {
    return { accepted: false, quantity: 0, riskCash, perUnitRisk, reason: 'Insufficient paper equity or cash.' };
  }
  const maxQtyByRisk = riskCash / perUnitRisk;
  const costPerUnit = input.entry * (1 + slippageRate) * (1 + halfSpread) * (1 + feeRate);
  if (!Number.isFinite(costPerUnit) || costPerUnit <= 0) {
    return { accepted: false, quantity: 0, riskCash, perUnitRisk, reason: 'Entry cost is outside the supported numeric range.' };
  }
  const maxQtyByCash = input.cash / costPerUnit;
  const grossHeadroom = Math.max(0, input.equity * traderConfig.MAX_GROSS_EXPOSURE_PCT / 100 - input.grossExposure);
  const symbolHeadroom = Math.max(0, input.equity * traderConfig.MAX_SYMBOL_EXPOSURE_PCT / 100 - input.symbolExposure);
  const quantity = Math.min(maxQtyByRisk, maxQtyByCash, grossHeadroom / input.entry, symbolHeadroom / input.entry);
  if (!Number.isFinite(quantity) || quantity <= 0) {
    return { accepted: false, quantity: 0, riskCash, perUnitRisk, reason: 'Exposure or cash limits leave no available position size.' };
  }
  return { accepted: true, quantity, riskCash, perUnitRisk };
}

export function estimateOpenLongStopRisk(position: Pick<PaperPosition, 'symbol' | 'entryPrice' | 'stopLoss' | 'quantity'>, costs: { feeRate?: number; slippageRate?: number; spreadRate?: number } = {}): number {
  const configuredCosts = resolveExecutionCostRates(position.symbol);
  const feeRate = costs.feeRate ?? configuredCosts.feeRatePerSide;
  const slippageRate = costs.slippageRate ?? configuredCosts.slippageRatePerSide;
  const spreadRate = costs.spreadRate ?? resolveSpreadRate(position.symbol, position.entryPrice).spreadRate;
  if (![position.entryPrice, position.quantity, feeRate, slippageRate, spreadRate].every(Number.isFinite)
    || position.entryPrice <= 0 || position.quantity <= 0 || feeRate < 0 || feeRate >= 1 || slippageRate < 0 || slippageRate >= 1 || spreadRate < 0 || spreadRate >= 1) return Number.POSITIVE_INFINITY;
  const stop = position.stopLoss ?? position.entryPrice;
  if (!Number.isFinite(stop) || stop <= 0) return Number.POSITIVE_INFINITY;
  const stopProceedsAfterCosts = stop * (1 - slippageRate) * (1 - spreadRate / 2) * (1 - feeRate);
  return Math.max(0, position.entryPrice - stopProceedsAfterCosts) * position.quantity;
}

export interface MarkToMarketSnapshot {
  equity: number;
  grossExposure: number;
  unrealizedPnl: number;
  drawdownPct: number;
  /** Positions without a valid current mark are shown at entry for diagnostics, never treated as verified risk inputs. */
  missingMarkSymbols: string[];
  positions: Array<{ position: PaperAccountState['positions'][number]; currentPrice: number; pnl: number; pnlPct: number; weight: number }>;
}

export function markToMarket(account: PaperAccountState, markPrices: Readonly<Record<string, number>>, startingEquity = traderConfig.TRADER_STARTING_EQUITY): MarkToMarketSnapshot {
  const openPositions = account.positions.filter((position) => position.status === 'open');
  const missingMarkSymbols = [...new Set(openPositions.filter((position) =>
    !Number.isFinite(markPrices[position.symbol]) || (markPrices[position.symbol] ?? 0) <= 0,
  ).map((position) => position.symbol))];
  const positions = openPositions.map((position) => {
    const suppliedMark = markPrices[position.symbol];
    const currentPrice = Number.isFinite(suppliedMark) && suppliedMark > 0 ? suppliedMark : position.entryPrice;
    const pnl = position.side === 'buy'
      ? (currentPrice - position.entryPrice) * position.quantity
      : (position.entryPrice - currentPrice) * position.quantity;
    return { position, currentPrice, pnl, pnlPct: position.entryPrice > 0 ? pnl / (position.entryPrice * position.quantity) : 0, weight: 0 };
  });
  const grossExposure = positions.reduce((sum, item) => sum + item.currentPrice * item.position.quantity, 0);
  const equity = Math.max(0, account.cash + grossExposure);
  const unrealizedPnl = positions.reduce((sum, item) => sum + item.pnl, 0);
  const equityPoints = [startingEquity];
  let realizedEquity = startingEquity;
  for (const trade of account.trades) {
    realizedEquity += trade.realizedPnl;
    equityPoints.push(realizedEquity);
  }
  equityPoints.push(equity);
  let peak = startingEquity;
  let drawdownPct = 0;
  for (const point of equityPoints) {
    peak = Math.max(peak, point);
    if (peak > 0) drawdownPct = Math.max(drawdownPct, (peak - point) / peak * 100);
  }
  return {
    equity,
    grossExposure,
    unrealizedPnl,
    drawdownPct,
    missingMarkSymbols,
    positions: positions.map((item) => ({ ...item, weight: equity > 0 ? item.currentPrice * item.position.quantity / equity : 0 })),
  };
}

// Keep shared paper and replay entry-risk limits in one deterministic gate.
export function evaluatePaperEntryRiskGate(input: {
  account: PaperAccountState;
  plan: Pick<TradePlan, 'id' | 'symbol' | 'side' | 'invalidation' | 'targets' | 'minRR'>;
  entryPrice: number;
  timestampMs: number;
  timeframe: Timeframe;
  markPrices: Readonly<Record<string, number>>;
  reservations?: Array<{ planId: string; symbol: string }>;
  feeRate?: number;
  slippageRate?: number;
  spreadRate?: number;
  riskPercent?: number;
  startingEquity?: number;
}): { approved: boolean; quantity: number; reason?: string } {
  if (input.plan.side !== 'long') return { approved: false, quantity: 0, reason: 'Paper account only supports long entries.' };
  const target = input.plan.targets[0]?.price;
  const stopDistance = input.entryPrice - input.plan.invalidation;
  if (!target || stopDistance <= 0 || (target - input.entryPrice) / stopDistance < Math.max(traderConfig.MIN_RR, input.plan.minRR)) {
    return { approved: false, quantity: 0, reason: 'Plan risk/reward is below the configured minimum.' };
  }
  if (!Number.isFinite(input.timestampMs)) return { approved: false, quantity: 0, reason: 'Entry timestamp is invalid.' };

  const reservations = (input.reservations ?? []).filter(({ planId }) => planId !== input.plan.id);
  const openPositions = input.account.positions.filter((position) => position.status === 'open');
  const sameSymbolOpen = openPositions.some((position) => position.symbol === input.plan.symbol);
  const sameSymbolReserved = reservations.some((reservation) => reservation.symbol === input.plan.symbol);
  if (sameSymbolOpen || sameSymbolReserved) return { approved: false, quantity: 0, reason: 'A paper position or pending entry is already reserved for this symbol.' };

  const dayStart = new Date(input.timestampMs).setUTCHours(0, 0, 0, 0);
  const dailyEntries = new Map<string, string>();
  for (const trade of input.account.trades) if (Date.parse(trade.openedAt) >= dayStart) dailyEntries.set(trade.positionId, trade.symbol);
  for (const position of input.account.positions) if (Date.parse(position.openedAt) >= dayStart) dailyEntries.set(position.id, position.symbol);
  if (dailyEntries.size + reservations.length >= traderConfig.MAX_TRADES_PER_DAY) {
    return { approved: false, quantity: 0, reason: `Daily trade cap reached (${traderConfig.MAX_TRADES_PER_DAY}).` };
  }
  const symbolEntries = [...dailyEntries.values()].filter((symbol) => symbol === input.plan.symbol).length
    + reservations.filter((reservation) => reservation.symbol === input.plan.symbol).length;
  if (symbolEntries >= traderConfig.MAX_TRADES_PER_SYMBOL_PER_DAY) {
    return { approved: false, quantity: 0, reason: `Daily trade cap for ${input.plan.symbol} reached (${traderConfig.MAX_TRADES_PER_SYMBOL_PER_DAY}).` };
  }
  if (openPositions.length + reservations.length >= traderConfig.MAX_CONCURRENT_POSITIONS) {
    return { approved: false, quantity: 0, reason: 'Maximum concurrent paper positions reached.' };
  }
  const cluster = getCorrelationCluster(input.plan.symbol);
  const correlated = cluster ? openPositions.filter((position) => getCorrelationCluster(position.symbol) === cluster).length
    + reservations.filter((reservation) => getCorrelationCluster(reservation.symbol) === cluster).length : 0;
  if (cluster && correlated >= traderConfig.MAX_CORRELATED_POSITIONS) {
    return { approved: false, quantity: 0, reason: 'Correlation cluster limit reached.' };
  }

  const marked = markToMarket(input.account, input.markPrices, input.startingEquity);
  if (marked.missingMarkSymbols.length) return { approved: false, quantity: 0, reason: `Risk approval requires a fresh mark for every open position: ${marked.missingMarkSymbols.join(', ')}.` };
  const weekStart = dayStart - ((new Date(dayStart).getUTCDay() + 6) % 7) * 86_400_000;
  const dailyPnl = input.account.trades.filter((trade) => Date.parse(trade.closedAt) >= dayStart).reduce((sum, trade) => sum + trade.realizedPnl, 0);
  const weeklyPnl = input.account.trades.filter((trade) => Date.parse(trade.closedAt) >= weekStart).reduce((sum, trade) => sum + trade.realizedPnl, 0);
  if (dailyPnl <= -(marked.equity * traderConfig.DAILY_LOSS_STOP_PCT / 100)) return { approved: false, quantity: 0, reason: 'Daily loss limit reached.' };
  if (weeklyPnl <= -(marked.equity * traderConfig.WEEKLY_LOSS_STOP_PCT / 100)) return { approved: false, quantity: 0, reason: 'Weekly loss limit reached.' };
  if (marked.drawdownPct >= traderConfig.MAX_DRAWDOWN_PCT) return { approved: false, quantity: 0, reason: 'Maximum drawdown limit reached.' };
  const cooldownReason = lossStreakCooldownReason({
    trades: input.account.trades,
    closedPositionIds: new Set(input.account.positions.filter((position) => position.status === 'closed').map((position) => position.id)),
    asOfMs: input.timestampMs,
    timeframe: input.timeframe,
  });
  if (cooldownReason) return { approved: false, quantity: 0, reason: cooldownReason };

  const sizing = calculatePositionSize({
    equity: marked.equity, entry: input.entryPrice, invalidation: input.plan.invalidation, cash: input.account.cash,
    grossExposure: marked.grossExposure,
    symbolExposure: marked.positions.filter((position) => position.position.symbol === input.plan.symbol)
      .reduce((sum, position) => sum + position.currentPrice * position.position.quantity, 0),
    symbol: input.plan.symbol, feeRate: input.feeRate, slippageRate: input.slippageRate, spreadRate: input.spreadRate, riskPercent: input.riskPercent,
  });
  if (!sizing.accepted) return { approved: false, quantity: 0, reason: sizing.reason };
  // Resolve each existing position's own symbol spread; never reuse the candidate symbol's spread for the whole portfolio.
  const openRisk = openPositions.reduce((sum, position) => sum + estimateOpenLongStopRisk(position, {
    feeRate: input.feeRate, slippageRate: input.slippageRate,
  }), 0);
  const heatHeadroom = Math.max(0, marked.equity * traderConfig.MAX_PORTFOLIO_HEAT_PCT / 100 - openRisk);
  const quantity = Math.min(sizing.quantity, heatHeadroom / sizing.perUnitRisk);
  if (!Number.isFinite(quantity) || quantity <= 0) return { approved: false, quantity: 0, reason: 'Portfolio heat limit reached.' };
  return { approved: true, quantity };
}
