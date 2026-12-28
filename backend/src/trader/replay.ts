// Deterministic candle replay using the same trigger executor and position manager as paper mode.
import { createHash } from 'node:crypto';
import type { Candle, Timeframe } from '../../../src/lib/types';
import { reducePaperPosition, simulatePaperOrder, type PaperAccountState, type PaperPosition } from '../engines/paper-execution';
import { resolveExecutionCostRates, resolveSpreadRate, traderConfig } from './config';
import { advanceTradePlan, type EntryGateResult } from './executor';
import { managePaperPosition } from './manager';
import type { TradePlan } from './types';
import { evaluatePaperEntryRiskGate, markToMarket } from './risk';
import { candleSeconds } from './candle-math';
import { atr } from '../../../src/lib/indicators';
import { analyzeMarketStructure } from '../../../src/lib/market-structure';

export interface ReplayTrade {
  positionId: string;
  planId: string;
  symbol: string;
  entryTime: number;
  exitTime: number;
  entryPrice: number;
  exitPrice: number;
  quantity: number;
  barsHeld: number;
  fees: number;
  slippage: number;
  spread: number;
  pnlAfterCosts: number;
  rMultipleAfterCosts: number;
  maeR: number | null;
  mfeR: number | null;
  exitReason: string;
  exits: ReplayExitLeg[];
}

export interface ReplayExitLeg {
  time: number;
  price: number;
  quantity: number;
  fees: number;
  slippage: number;
  spread: number;
  pnlAfterCosts: number;
  maeR: number | null;
  mfeR: number | null;
  reason: string;
}

export interface ReplayEquityPoint {
  barIndex: number;
  time: number;
  balance: number;
  equity: number | null;
  unrealizedPnl: number | null;
  missingMarkSymbols: string[];
}

export interface ReplayOpenPosition {
  position: PaperPosition;
  exits: ReplayExitLeg[];
}

export interface ReplayResult {
  datasetId: string;
  configHash: string;
  engineVersions: Record<string, string>;
  barsProcessed: number;
  trades: ReplayTrade[];
  openPositions: ReplayOpenPosition[];
  equityCurve: ReplayEquityPoint[];
  finalPlans: TradePlan[];
  shadowSignals: Array<{ barIndex: number; planId: string; reason: string }>;
}

// Cancellation is a distinct terminal outcome so job workers never persist a partial replay as complete.
export class ReplayCancelledError extends Error {
  constructor() { super('Paper replay was cancelled.'); this.name = 'ReplayCancelledError'; }
}

export function replayClosedCandles(input: {
  symbol: string;
  timeframe: Timeframe;
  candles: Candle[];
  /** Bars before this timestamp warm indicators only; no plans or positions may start before it. */
  replayStartTime?: number;
  invalidationCandles?: Candle[];
  datasetId: string;
  config?: { feeRate: number; slippageRate: number; initialEquity?: number; riskPercent?: number;
    trailingStopEnabled?: boolean; timeStopBars?: number; stopAtrMultiple?: number; targetR?: number };
  plansAt?: (history: Candle[], barIndex: number) => TradePlan[];
  gate?: (plan: TradePlan, entryPrice: number) => EntryGateResult;
  shadowMode?: boolean;
  engineVersions?: Record<string, string>;
  onProgress?: (completedBars: number, totalBars: number) => void;
  shouldCancel?: () => boolean;
}): ReplayResult {
  const candles = input.candles;
  for (let index = 0; index < candles.length; index += 1) {
    const candle = candles[index]!;
    // Poll cancellation and progress at deterministic bar boundaries in the worker thread.
    if (input.shouldCancel?.()) throw new ReplayCancelledError();
    if (index > 0 && candle.time <= candles[index - 1]!.time) throw new Error('Replay candles must be strictly chronological.');
    if (![candle.open, candle.high, candle.low, candle.close, candle.volume].every(Number.isFinite)) throw new Error('Replay candle contains non-finite data.');
    if (candle.high < Math.max(candle.open, candle.close) || candle.low > Math.min(candle.open, candle.close)) throw new Error('Replay candle OHLC values are inconsistent.');
  }
  if (input.replayStartTime !== undefined && !Number.isFinite(input.replayStartTime)) {
    throw new Error('Replay start time must be a finite Unix timestamp.');
  }
  const replayStartIndex = input.replayStartTime === undefined
    ? 0 : candles.findIndex((candle) => candle.time >= input.replayStartTime!);
  const replayBarCount = replayStartIndex < 0 ? 0 : candles.length - replayStartIndex;
  // Hash the full effective run configuration so changed settings produce a distinct replay identity.
  const configuredCosts = resolveExecutionCostRates(input.symbol);
  const costs = { feeRate: input.config?.feeRate ?? configuredCosts.feeRatePerSide,
    slippageRate: input.config?.slippageRate ?? configuredCosts.slippageRatePerSide,
    initialEquity: input.config?.initialEquity ?? traderConfig.TRADER_STARTING_EQUITY,
    riskPercent: input.config?.riskPercent ?? traderConfig.RISK_PER_TRADE_PCT,
    trailingStopEnabled: input.config?.trailingStopEnabled ?? true,
    timeStopBars: input.config?.timeStopBars ?? traderConfig.TIME_STOP_BARS,
    stopAtrMultiple: input.config?.stopAtrMultiple ?? 1, targetR: input.config?.targetR ?? traderConfig.MIN_RR };
  if (![costs.feeRate, costs.slippageRate].every((value) => Number.isFinite(value) && value >= 0 && value < 1)) throw new Error('Replay costs must be rates from zero up to (but not including) one.');
  const configHash = createHash('sha256').update(JSON.stringify({ costs, traderConfig })).digest('hex');
  let plans: TradePlan[] = [];
  const pending: Map<string, NonNullable<ReturnType<typeof advanceTradePlan>['pendingOrder']>> = new Map();
  let positions: PaperPosition[] = [];
  let replayAccount: PaperAccountState = { accountId: 'replay', cash: costs.initialEquity, positions: [], trades: [] };
  const trades: ReplayTrade[] = [];
  const exitsByPosition = new Map<string, ReplayExitLeg[]>();
  const equityCurve: ReplayEquityPoint[] = [];
  const shadowSignals: ReplayResult['shadowSignals'] = [];
  const entryReservations = new Map<string, string>();
  for (let index = 0; index < candles.length; index += 1) {
    if (replayStartIndex < 0 || index < replayStartIndex) continue;
    if (input.shouldCancel?.()) throw new ReplayCancelledError();
    const candle = candles[index]!;
    const completedReplayBars = index - replayStartIndex + 1;
    if (completedReplayBars === 1 || completedReplayBars === replayBarCount || completedReplayBars % 25 === 0) {
      input.onProgress?.(completedReplayBars, replayBarCount);
    }
    const candleClose = candle.time + candleSeconds(input.timeframe, candle.time);
    // Planner receives a copy ending at the current closed candle; it cannot read future bars.
    const newPlans = input.plansAt?.(candles.slice(0, index + 1), index) ?? [];
    for (const plan of newPlans) {
      if (plan.symbol !== input.symbol) throw new Error(`Replay plan symbol ${plan.symbol} does not match the replay symbol ${input.symbol}.`);
      if (!plans.some((existing) => existing.id === plan.id)) plans.push(plan);
    }
    if (input.shadowMode ?? traderConfig.SHADOW_MODE_ENABLED) {
      for (const plan of newPlans) shadowSignals.push({ barIndex: index, planId: plan.id, reason: 'Would evaluate this pre-registered plan in shadow mode.' });
      continue;
    }
    const nextPlans = [...plans];
    const openedOnBar = new Set<string>();
    const replayGate = (plan: TradePlan, price: number) => {
      if (input.gate) return input.gate(plan, price);
      const result = evaluatePaperEntryRiskGate({
        account: replayAccount,
        plan,
        entryPrice: price,
        timestampMs: candleClose * 1000,
        timeframe: plan.triggerTimeframe ?? '15m',
        markPrices: { [input.symbol]: candle.close },
        reservations: [...entryReservations].map(([planId, symbol]) => ({ planId, symbol })),
        feeRate: costs.feeRate,
        slippageRate: costs.slippageRate,
        spreadRate: resolveSpreadRate(input.symbol, candle.close).spreadRate,
        riskPercent: costs.riskPercent,
        startingEquity: costs.initialEquity,
      });
      if (result.approved) entryReservations.set(plan.id, plan.symbol);
      return result;
    };
    for (const [planIndex, plan] of plans.entries()) {
      if (!['WATCHING', 'ARMED', 'PENDING_ORDER'].includes(plan.status)) continue;
      const step = advanceTradePlan({
        plan, candle, previousCandle: candles[index - 1], recentCandles: candles.slice(Math.max(0, index - 20), index + 1),
        barIndex: index, timeframe: plan.triggerTimeframe ?? '15m', pendingOrder: pending.get(plan.id),
        gate: (price) => replayGate(plan, price),
        orderIdFactory: () => `replay-${createHash('sha256').update(`${input.datasetId}:${plan.id}:${index}`).digest('hex').slice(0, 32)}`,
      });
      nextPlans[planIndex] = step.plan;
      if (step.pendingOrder) pending.set(plan.id, step.pendingOrder);
      if (step.fill) {
        const order = step.fill.order;
        const openedAt = new Date(candle.time * 1000).toISOString();
        const opened = simulatePaperOrder(replayAccount, {
          orderId: order.id, positionId: order.id, decisionId: `plan-${plan.id}`, assetId: plan.symbol,
          symbol: plan.symbol, decision: { decision: 'BUY', entry: step.fill.price, invalidation: plan.invalidation,
            targets: plan.targets.map(({ price }) => ({ price })), timestamp: openedAt },
          riskApproved: true, portfolioApproved: true, quantity: order.quantity, requestedPrice: step.fill.price,
          feeRate: costs.feeRate, slippageRate: costs.slippageRate,
          spreadRate: resolveSpreadRate(input.symbol, candle.close).spreadRate, stopLoss: plan.invalidation,
          takeProfit: plan.targets[0]?.price, targets: plan.targets, planId: plan.id,
          datasetId: plan.datasetId, executionVersion: 'paper-simulator-1.0.0', timestamp: openedAt,
        });
        if (opened.accepted) {
          replayAccount = opened.account;
          const position = replayAccount.positions.at(-1)!;
          openedOnBar.add(position.id);
          positions.push(position);
          entryReservations.delete(plan.id);
        }
      }
      if (!['WATCHING', 'ARMED', 'PENDING_ORDER'].includes(step.plan.status)) entryReservations.delete(plan.id);
    }
    plans = nextPlans;
    // Manager inputs use only the replay history available at this closed candle.
    const managementHistory = positions.some((position) => position.status === 'open') ? candles.slice(0, index + 1) : undefined;
    const managementAtr = managementHistory ? atr(managementHistory, 14).at(-1) : undefined;
    const structure = managementHistory ? analyzeMarketStructure(managementHistory) : undefined;
    const stillOpen: PaperPosition[] = [];
    for (const position of positions) {
      if (position.status !== 'open') continue;
      if (openedOnBar.has(position.id)) { stillOpen.push(position); continue; }
      const plan = plans.find((candidate) => candidate.id === position.planId);
      const invalidationCandle = position.thesisInvalidatedAt || plan?.side !== 'long' || position.side !== 'buy'
        ? undefined
        : input.invalidationCandles?.find((candidate) =>
          (candidate.time + candleSeconds('4h', candidate.time)) * 1000 > Date.parse(position.openedAt)
          && (candidate.time + candleSeconds('4h', candidate.time)) * 1000 <= candle.time * 1000
          && candidate.close < plan.invalidation);
      const thesisInvalidatedAt = position.thesisInvalidatedAt ?? (invalidationCandle
        ? new Date((invalidationCandle.time + candleSeconds('4h', invalidationCandle.time)) * 1000).toISOString()
        : undefined);
      const managed = managePaperPosition({
        position: thesisInvalidatedAt ? { ...position, thesisInvalidatedAt } : position,
        candle,
        atr: managementAtr,
        swingLow: structure?.lows.at(-1)?.value,
        swingHigh: structure?.highs.at(-1)?.value,
        thesisInvalidatedAt,
        feeRate: costs.feeRate,
        trailingStopEnabled: costs.trailingStopEnabled,
        timeStopBars: costs.timeStopBars,
      });
      const managedPosition = { ...managed.position, quantity: position.quantity, entryFee: position.entryFee, entrySlippage: position.entrySlippage, status: 'open' as const };
      replayAccount = { ...replayAccount, positions: replayAccount.positions.map((candidate) => candidate.id === position.id ? managedPosition : candidate) };
      for (const exit of managed.exits) {
        const reduced = reducePaperPosition(replayAccount, position.id, exit.quantity, exit.price, costs.feeRate,
          'paper-simulator-1.0.0', `replay-${index}-${position.id}-${trades.length}`, new Date(candle.time * 1000).toISOString(),
          exit.reason, candle, costs.slippageRate, resolveSpreadRate(input.symbol, candle.close).spreadRate);
        if ('error' in reduced) continue;
        replayAccount = reduced.account;
        const trade = reduced.trade;
        const legs = exitsByPosition.get(position.id) ?? [];
        legs.push({ time: candle.time, price: trade.exitPrice, quantity: trade.quantity, fees: trade.fees,
          slippage: trade.slippage, spread: trade.spread, pnlAfterCosts: trade.realizedPnl, maeR: trade.maeR, mfeR: trade.mfeR, reason: exit.reason });
        exitsByPosition.set(position.id, legs);
      }
      const current = replayAccount.positions.find((candidate) => candidate.id === position.id);
      if (current?.status === 'open') stillOpen.push(current);
      else {
        const legs = exitsByPosition.get(position.id) ?? [];
        const totalQuantity = legs.reduce((sum, leg) => sum + leg.quantity, 0);
        const totalPnl = legs.reduce((sum, leg) => sum + leg.pnlAfterCosts, 0);
        const risk = (position.initialRisk ?? 0) * (position.initialQuantity ?? totalQuantity);
        // Each paper exit leg already includes its allocated opening and exit costs; sum legs once.
        const totalFees = legs.reduce((sum, leg) => sum + leg.fees, 0);
        const totalSlippage = legs.reduce((sum, leg) => sum + leg.slippage, 0);
        const totalSpread = legs.reduce((sum, leg) => sum + leg.spread, 0);
        const lastExit = legs.at(-1);
        if (lastExit && totalQuantity > 0) trades.push({
          positionId: position.id, planId: position.planId ?? '', symbol: position.symbol,
          entryTime: Date.parse(position.openedAt) / 1000, exitTime: lastExit.time, entryPrice: position.entryPrice,
          exitPrice: legs.reduce((sum, leg) => sum + leg.price * leg.quantity, 0) / totalQuantity,
          quantity: totalQuantity, barsHeld: (position.barsHeld ?? 0) + 1, fees: totalFees, slippage: totalSlippage, spread: totalSpread, pnlAfterCosts: totalPnl,
          rMultipleAfterCosts: risk > 0 ? totalPnl / risk : 0, maeR: lastExit?.maeR ?? null,
          mfeR: lastExit?.mfeR ?? null, exitReason: [...new Set(legs.map((leg) => leg.reason))].join(' + '), exits: legs,
        });
        exitsByPosition.delete(position.id);
        if (plan) {
          const planIndex = plans.indexOf(plan);
          if (planIndex >= 0 && plan.status === 'OPEN') plans[planIndex] = { ...plan, status: 'CLOSED', updatedAt: new Date(candle.time * 1000).toISOString() };
        }
      }
    }
    positions = stillOpen;

    // Only the replay instrument has a verified mark; unsupported cross-symbol plans are rejected above.
    const knownMarks = { [input.symbol]: candle.close };
    const liquidationMarks = Object.fromEntries(Object.entries(knownMarks).map(([symbol, price]) => {
      const halfSpread = resolveSpreadRate(symbol, price).spreadRate / 2;
      return [symbol, price * (1 - costs.slippageRate) * (1 - halfSpread) * (1 - costs.feeRate)];
    }));
    const marked = markToMarket(replayAccount, liquidationMarks, costs.initialEquity);
    const realizedPnl = replayAccount.trades.reduce((sum, trade) => sum + trade.realizedPnl, 0);
    const missingMarkSymbols = marked.missingMarkSymbols;
    equityCurve.push({
      barIndex: index,
      time: candleClose,
      balance: costs.initialEquity + realizedPnl,
      equity: missingMarkSymbols.length ? null : marked.equity,
      unrealizedPnl: missingMarkSymbols.length ? null : marked.unrealizedPnl,
      missingMarkSymbols,
    });
  }
  const openPositions = positions.map((position) => ({ position, exits: exitsByPosition.get(position.id) ?? [] }));
  return { datasetId: input.datasetId, configHash, engineVersions: input.engineVersions ?? {}, barsProcessed: replayBarCount,
    trades, openPositions, equityCurve, finalPlans: plans, shadowSignals };
}

export function evaluateCostSensitivity(input: Parameters<typeof replayClosedCandles>[0]) {
  const base = input.config ?? { feeRate: traderConfig.FEE_RATE, slippageRate: traderConfig.SLIPPAGE_RATE };
  return {
    base: replayClosedCandles({ ...input, config: base }),
    doubledFees: replayClosedCandles({ ...input, config: { ...base, feeRate: Math.min(0.999999, base.feeRate * 2) } }),
    doubledSlippage: replayClosedCandles({ ...input, config: { ...base, slippageRate: Math.min(0.999999, base.slippageRate * 2) } }),
  };
}

export function walkForward<T>(input: { observations: T[]; trainSize: number; validationSize: number; testSize: number; stepSize?: number }) {
  const { observations, trainSize, validationSize, testSize } = input;
  const step = input.stepSize ?? testSize;
  if (![trainSize, validationSize, testSize, step].every((value) => Number.isInteger(value) && value > 0)) throw new Error('Walk-forward window sizes must be positive integers.');
  const folds: Array<{ train: T[]; validation: T[]; test: T[] }> = [];
  for (let start = 0; start + trainSize + validationSize + testSize <= observations.length; start += step) {
    folds.push({ train: observations.slice(start, start + trainSize), validation: observations.slice(start + trainSize, start + trainSize + validationSize), test: observations.slice(start + trainSize + validationSize, start + trainSize + validationSize + testSize) });
  }
  return folds;
}
