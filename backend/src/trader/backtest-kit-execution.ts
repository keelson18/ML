// Backtest Kit owns historical order simulation; this adapter keeps the app's
// provider candles and planner as the data and signal sources.
import { createHash } from 'node:crypto';
import {
  addExchangeSchema, addFrameSchema, addStrategySchema, Backtest, commitBreakeven, commitClosePending,
  commitTrailingStopCost, getTimestamp, setConfig, stopStrategy,
  type ICandleData, type IPublicSignalRow, type IStrategyTickResultClosed,
} from 'backtest-kit';
import type { Candle, Timeframe } from '../../../src/lib/types';
import { analyzeMarketStructure } from '../../../src/lib/market-structure';
import { atr } from '../../../src/lib/indicators';
import { createTradePlan } from './planner';
import { candleSeconds } from './candle-math';
import { resolveSpreadRate, traderConfig } from './config';
import { resolveDecisionAssumptions } from '../engines/decision-assumptions';

type Input = {
  jobId: string; symbol: string; startTime: number; endTime: number; datasetId: string;
  minute: Candle[]; candles: Candle[]; setup: Candle[]; fourHour: Candle[]; daily: Candle[];
  feeRate: number; slippageRate: number; initialEquity: number; riskPercent: number;
  stopAtrMultiple: number; targetR: number; trailingStopEnabled: boolean; timeStopBars: number;
  randomBaseline?: boolean;
  provider: string; sourceInstrument: string; dataHash: string; codeRevision: string;
  coverage: Record<string, { start: number; end: number; bars: number; warmupBars: number; gaps: number; flatBars: number; volumeProvided: boolean }>;
};

type Progress = (value: number) => void;
type Cancellation = () => boolean;

const INTERVALS: Record<string, Timeframe> = { '1m': '1m', '15m': '15m', '1h': '1h', '4h': '4h', '1d': '1d' };
const STRATEGY_INTERVAL_SECONDS = 15 * 60;

function dataFor(input: Input, interval: string): Candle[] {
  const values: Partial<Record<Timeframe, Candle[]>> = {
    '1m': input.minute, '15m': input.candles, '1h': input.setup, '4h': input.fourHour, '1d': input.daily,
  };
  const timeframe = INTERVALS[interval];
  if (!timeframe || !values[timeframe]) throw new Error(`Backtest Kit requested unsupported candle interval: ${interval}`);
  return values[timeframe]!;
}

function fromKitCandle(candle: Candle): ICandleData {
  return { timestamp: candle.time * 1000, open: candle.open, high: candle.high, low: candle.low, close: candle.close, volume: candle.volume };
}

function validCandle(candle: Candle): boolean {
  return [candle.time, candle.open, candle.high, candle.low, candle.close, candle.volume].every(Number.isFinite)
    && candle.low > 0 && candle.low <= Math.min(candle.open, candle.close)
    && candle.high >= Math.max(candle.open, candle.close) && candle.volume >= 0;
}

type ClosedEvent = Omit<IStrategyTickResultClosed, 'closeReason'> & { closeReason: IStrategyTickResultClosed['closeReason'] | 'time-stop' };

export function applyHalfSpreadToBacktestPrices(input: {
  side: 'long' | 'short';
  entryReferencePrice: number;
  exitReferencePrice: number;
  quantity: number;
  entrySpreadRate: number;
  exitSpreadRate: number;
}) {
  const values = [input.entryReferencePrice, input.exitReferencePrice, input.quantity, input.entrySpreadRate, input.exitSpreadRate];
  if (!values.every(Number.isFinite) || input.entryReferencePrice <= 0 || input.exitReferencePrice <= 0
    || input.quantity <= 0 || input.entrySpreadRate < 0 || input.entrySpreadRate >= 1
    || input.exitSpreadRate < 0 || input.exitSpreadRate >= 1) {
    throw new Error('Backtest spread adjustment requires positive prices and quantity plus valid spread rates.');
  }
  const entryHalf = input.entrySpreadRate / 2;
  const exitHalf = input.exitSpreadRate / 2;
  const entryPrice = input.entryReferencePrice * (input.side === 'long' ? 1 + entryHalf : 1 - entryHalf);
  const exitPrice = input.exitReferencePrice * (input.side === 'long' ? 1 - exitHalf : 1 + exitHalf);
  return {
    entryPrice, exitPrice,
    entrySpread: Math.abs(entryPrice - input.entryReferencePrice) * input.quantity,
    exitSpread: Math.abs(input.exitReferencePrice - exitPrice) * input.quantity,
  };
}

function buildResult(input: Input, closedEvents: Array<{ event: ClosedEvent; signal: IPublicSignalRow }>, opened: Map<string, IPublicSignalRow>, plans: Map<string, ReturnType<typeof createTradePlan>['plan']>, progress: number) {
  const closed = closedEvents.map(({ event, signal }) => {
    const entry = signal.pendingAt / 1000;
    const exit = event.closeTimestamp / 1000;
    const quantity = signal.cost / signal.priceOpen;
    const entrySpreadRate = resolveSpreadRate(input.symbol, signal.priceOpen).spreadRate;
    const exitSpreadRate = resolveSpreadRate(input.symbol, event.pnl.priceClose).spreadRate;
    const adjusted = applyHalfSpreadToBacktestPrices({
      side: signal.position === 'long' ? 'long' : 'short',
      entryReferencePrice: signal.priceOpen, exitReferencePrice: event.pnl.priceClose, quantity,
      entrySpreadRate, exitSpreadRate,
    });
    const { entryPrice, exitPrice, entrySpread, exitSpread } = adjusted;
    const spread = entrySpread + exitSpread;
    const isLong = signal.position === 'long';
    const pnl = event.pnl.pnlCost - spread;
    const stopHalfSpread = resolveSpreadRate(input.symbol, signal.originalPriceStopLoss).spreadRate / 2;
    const adjustedStop = signal.originalPriceStopLoss * (isLong ? 1 - stopHalfSpread : 1 + stopHalfSpread);
    const riskCash = quantity * Math.abs(entryPrice - adjustedStop);
    const fees = signal.cost * input.feeRate * 2;
    const slippage = signal.cost * input.slippageRate * 2;
    const planId = String(signal.payload?.planId ?? signal.id);
    const close = { time: exit, price: exitPrice, quantity, fees, slippage, spread, pnlAfterCosts: pnl, reason: event.closeReason };
    return {
      positionId: signal.id, planId, symbol: input.symbol, entryTime: entry, exitTime: exit,
      entryPrice, exitPrice, quantity,
      barsHeld: Math.max(1, Math.ceil((exit - entry) / STRATEGY_INTERVAL_SECONDS)), fees, slippage, spread,
      pnlAfterCosts: pnl, rMultipleAfterCosts: riskCash > 0 ? pnl / riskCash : 0,
      maeR: Number.isFinite(signal._fall?.pnlCost) && riskCash > 0 ? signal._fall.pnlCost / riskCash : null,
      mfeR: Number.isFinite(signal._peak?.pnlCost) && riskCash > 0 ? signal._peak.pnlCost / riskCash : null,
      exitReason: event.closeReason, exits: [close],
    };
  }).sort((a, b) => a.exitTime - b.exitTime);

  const openPositions = [...opened.values()].map((signal) => ({
    position: { id: signal.id, planId: String(signal.payload?.planId ?? signal.id), symbol: input.symbol,
      side: signal.position, entryPrice: signal.priceOpen * (signal.position === 'long'
        ? 1 + resolveSpreadRate(input.symbol, signal.priceOpen).spreadRate / 2
        : 1 - resolveSpreadRate(input.symbol, signal.priceOpen).spreadRate / 2), quantity: signal.cost / signal.priceOpen,
      stopLoss: signal.priceStopLoss, takeProfit: signal.priceTakeProfit,
      entryFee: signal.cost * input.feeRate, entrySlippage: signal.cost * input.slippageRate,
      entrySpread: Math.abs(signal.cost / signal.priceOpen * (signal.priceOpen * (signal.position === 'long'
        ? 1 + resolveSpreadRate(input.symbol, signal.priceOpen).spreadRate / 2
        : 1 - resolveSpreadRate(input.symbol, signal.priceOpen).spreadRate / 2) - signal.priceOpen)),
      openedAt: new Date(signal.pendingAt).toISOString() }, exits: [],
  }));

  const allPlans = [...plans.entries()].map(([id, plan]) => ({
    id, status: closed.some((trade) => trade.planId === id) ? 'completed'
      : openPositions.some((position) => position.position.planId === id) ? 'open' : plan?.status ?? 'watching',
    invalidation: plan?.invalidation ?? 0,
    targets: plan?.targets.map(({ price, fractionOfPosition }) => ({ price, fractionOfPosition })) ?? [],
    thesis: plan?.thesis ?? 'A validated trend-pullback setup was evaluated.',
  }));

  let realized = 0;
  let closeIndex = 0;
  const positionTimeline = [
    ...closed.map((trade) => ({ id: trade.positionId, entryTime: trade.entryTime, exitTime: trade.exitTime,
      entryPrice: trade.entryPrice, quantity: trade.quantity, side: 'long' as const, pnl: trade.pnlAfterCosts })),
    ...openPositions.map((item) => ({ id: item.position.id, entryTime: Date.parse(item.position.openedAt) / 1000,
      exitTime: Infinity, entryPrice: item.position.entryPrice, quantity: item.position.quantity,
      side: item.position.side, pnl: 0 })),
  ].sort((a, b) => a.entryTime - b.entryTime);
  let entryIndex = 0;
  const active = new Map<string, (typeof positionTimeline)[number]>();
  const bars = input.candles.filter((candle) => candle.time >= input.startTime && candle.time < input.endTime);
  const equityCurve = bars.map((bar, index) => {
    const barEnd = candleSeconds('15m', bar.time) + bar.time;
    while (entryIndex < positionTimeline.length && positionTimeline[entryIndex]!.entryTime <= barEnd) {
      const position = positionTimeline[entryIndex++]!;
      active.set(position.id, position);
    }
    while (closeIndex < closed.length && closed[closeIndex]!.exitTime <= barEnd) realized += closed[closeIndex++]!.pnlAfterCosts;
    for (const [id, position] of active) if (position.exitTime <= barEnd) active.delete(id);
    const balance = input.initialEquity + realized;
    const unrealizedPnl = [...active.values()].reduce((sum, item) => {
      const direction = item.side === 'long' ? 1 : -1;
      const exitHalfSpread = resolveSpreadRate(input.symbol, bar.close).spreadRate / 2;
      const executableExit = item.side === 'long' ? bar.close * (1 - exitHalfSpread) : bar.close * (1 + exitHalfSpread);
      return sum + item.quantity * (executableExit - item.entryPrice) * direction;
    }, 0);
    return { barIndex: index, time: bar.time, balance, equity: balance + unrealizedPnl, unrealizedPnl, missingMarkSymbols: [] as string[] };
  });

  const hash = createHash('sha256').update(JSON.stringify({ input: { ...input, minute: undefined, candles: undefined, setup: undefined, fourHour: undefined, daily: undefined }, dataHash: input.dataHash })).digest('hex');
  const randomBaseline = { runs: 0, returnPct: null, maxDrawdownPct: null, positionsPerRun: null,
    unavailableReason: 'Randomized comparison is not enabled for the Backtest Kit execution adapter yet.' };
  return {
    datasetId: input.datasetId, configHash: hash,
    engineVersions: { execution: 'backtest-kit@23.7.0', planner: 'trend-pullback-v1', codeRevision: input.codeRevision },
    assumptions: { ...resolveDecisionAssumptions(traderConfig.MIN_RR), decisionTimeframe: '15m' as const, executionTimeframe: '1m' as const,
      entryPriceMethod: 'Backtest Kit VWAP from its default five recent closed 1m candles',
      feeRate: input.feeRate, slippageRate: input.slippageRate,
      spread: traderConfig.SPREAD_VALUES_JSON[input.symbol] !== undefined
        ? { type: 'absolute' as const, value: traderConfig.SPREAD_VALUES_JSON[input.symbol]! }
        : { type: 'fractional' as const, value: traderConfig.SPREAD_RATES_JSON[input.symbol]! },
      initialEquity: input.initialEquity,
      riskPercent: input.riskPercent, sizingRule: 'risk budget divided by planned entry-to-stop distance, capped at initial deposit',
      stopAtrMultiple: input.stopAtrMultiple, targetR: Math.max(input.targetR, traderConfig.MIN_RR), trailingStopEnabled: input.trailingStopEnabled,
      breakEvenR: traderConfig.BREAK_EVEN_R, trailStartR: traderConfig.TRAIL_START_R,
      trailingAtrMultiple: traderConfig.TRAILING_ATR_MULTIPLE, timeStopBars: input.timeStopBars,
      minimumTimeStopProgressR: traderConfig.TIME_STOP_MIN_PROGRESS_R },
    barsProcessed: bars.length, trades: closed, openPositions, equityCurve, finalPlans: allPlans,
    shadowSignals: [], ...(input.randomBaseline ? { randomBaseline } : {}),
    source: { provider: input.provider, sourceInstrument: input.sourceInstrument, dataHash: input.dataHash,
      codeRevision: input.codeRevision, range: { start: input.startTime, end: input.endTime },
      coverage: input.coverage, barsTested: bars.length, priceCandles: bars },
    progress,
  };
}

export async function runBacktestKit(input: Input, shouldCancel: Cancellation, onProgress: Progress) {
  const strategyName = `ml-research-${input.jobId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const frameName = `range-${input.jobId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const data: Partial<Record<Timeframe, Candle[]>> = {
    '1m': input.minute, '15m': input.candles, '1h': input.setup, '4h': input.fourHour, '1d': input.daily,
  };
  for (const series of Object.values(data)) {
    if (!series?.length || series.some((candle) => !validCandle(candle))) throw new Error('data_unavailable');
  }
  if (!resolveSpreadRate(input.symbol, input.candles[0]!.close).configured) throw new Error('spread_assumption_missing');

  setConfig({
    CC_PERCENT_FEE: input.feeRate * 100,
    CC_PERCENT_SLIPPAGE: input.slippageRate * 100,
  });

  addExchangeSchema({
    exchangeName: `provider-${input.jobId.replace(/[^a-zA-Z0-9_-]/g, '')}`,
    getCandles: async (symbol, interval, since, limit) => {
      if (symbol !== input.symbol || !Number.isSafeInteger(limit) || limit < 1) return [];
      const timeframe = INTERVALS[interval];
      if (!timeframe) throw new Error(`Unsupported Backtest Kit interval: ${interval}`);
      const rows = dataFor(input, interval);
      const through = await getTimestamp();
      return rows.filter((candle) => candle.time * 1000 >= since.getTime()
        && ((candle.closeTime ?? candle.time + candleSeconds(timeframe, candle.time)) * 1000) <= through)
        .slice(0, limit).map(fromKitCandle);
    },
    formatPrice: async (_symbol, price) => String(price),
    formatQuantity: async (_symbol, quantity) => String(quantity),
  });

  addFrameSchema({ frameName, entryInterval: '15m', watchInterval: '1m',
    startDate: new Date(input.startTime * 1000), endDate: new Date(input.endTime * 1000 - 1) });

  const plans = new Map<string, ReturnType<typeof createTradePlan>['plan']>();
  const closedEvents: Array<{ event: ClosedEvent; signal: IPublicSignalRow }> = [];
  const opened = new Map<string, IPublicSignalRow>();
  const timeStoppedSignals = new Set<string>();
  const breakEvenSignals = new Set<string>();
  let lastPlanId: string | undefined;
  let lastReported = 0;

  addStrategySchema({
    strategyName, interval: '15m',
    getSignal: async (symbol, when) => {
      if (shouldCancel()) return null;
      const asOf = when.getTime();
      const completed = (candles: Candle[], timeframe: Timeframe) => candles.filter((candle) =>
        (candle.closeTime ?? candle.time + candleSeconds(timeframe, candle.time)) * 1000 <= asOf);
      const trigger = completed(input.candles, '15m');
      const setup = completed(input.setup, '1h');
      const fourHour = completed(input.fourHour, '4h');
      const daily = completed(input.daily, '1d');
      const latestTrigger = trigger.at(-1);
      if (!latestTrigger || !trigger.at(-2) || latestTrigger.time < input.startTime) return null;
      if (!resolveSpreadRate(symbol, latestTrigger.close).configured) return null;
      const planned = createTradePlan({ accountId: `backtest:${input.jobId}`, symbol,
        htfCandles: { '4h': fourHour, '1d': daily }, setupCandles: setup, triggerCandles: trigger,
        triggerTimeframe: '15m', datasetId: input.datasetId, asOf,
        stopAtrMultiple: input.stopAtrMultiple, targetR: Math.max(input.targetR, traderConfig.MIN_RR) });
      const plan = planned.plan;
      if (!plan) return null;
      plans.set(plan.id, plan);
      const prior = trigger.at(-2)!;
      const triggerLevel = plan.trigger.kind === 'close_above_level' ? plan.trigger.level : undefined;
      if (triggerLevel === undefined || latestTrigger.close <= triggerLevel || prior.close > triggerLevel || plan.id === lastPlanId) return null;
      lastPlanId = plan.id;
      const stopDistancePct = Math.abs(plan.zone.high - plan.invalidation) / plan.zone.high;
      if (!Number.isFinite(stopDistancePct) || stopDistancePct <= 0) return null;
      const riskBudget = input.initialEquity * (input.riskPercent / 100);
      const positionCost = Math.min(input.initialEquity, riskBudget / stopDistancePct);
      return {
        position: plan.side === 'short' ? 'short' : 'long',
        priceStopLoss: plan.invalidation,
        priceTakeProfit: plan.targets[0]!.price,
        // The app's time-stop only closes when the trade has not made enough R progress.
        minuteEstimatedTime: Infinity,
        cost: positionCost,
        isolated: false,
        note: plan.thesis,
        payload: { planId: plan.id, datasetId: input.datasetId },
      };
    },
    callbacks: {
      onActive: async (symbol, signal, currentPrice, when, backtest) => {
        if (!backtest) return;
        const elapsedBars = Math.floor((when.getTime() - signal.pendingAt) / (STRATEGY_INTERVAL_SECONDS * 1000));
        const initialRisk = Math.abs(signal.priceOpen - signal.originalPriceStopLoss);
        if (initialRisk <= 0) return;
        const progressR = signal.position === 'long'
          ? (currentPrice - signal.priceOpen) / initialRisk
          : (signal.priceOpen - currentPrice) / initialRisk;
        if (elapsedBars >= input.timeStopBars && progressR < traderConfig.TIME_STOP_MIN_PROGRESS_R) {
          timeStoppedSignals.add(signal.id);
          await commitClosePending(symbol, { note: 'Backtest time stop: insufficient progress.' });
          return;
        }
        if (!input.trailingStopEnabled) return;
        const history = input.minute.filter((candle) =>
          (candle.closeTime ?? candle.time + 60) * 1000 <= when.getTime());
        if (history.length < 50) return;
        const favorableR = signal.position === 'long'
          ? (history.at(-1)!.high - signal.priceOpen) / initialRisk
          : (signal.priceOpen - history.at(-1)!.low) / initialRisk;
        if (favorableR >= traderConfig.BREAK_EVEN_R && !breakEvenSignals.has(signal.id)) {
          if (await commitBreakeven(symbol)) breakEvenSignals.add(signal.id);
        }
        if (favorableR < traderConfig.TRAIL_START_R) return;
        const atrValue = atr(history, 14).at(-1);
        const structure = analyzeMarketStructure(history, undefined, '1m');
        const last = history.at(-1)!;
        if (!atrValue || atrValue <= 0) return;
        const atrStop = signal.position === 'long' ? last.close - atrValue * traderConfig.TRAILING_ATR_MULTIPLE
          : last.close + atrValue * traderConfig.TRAILING_ATR_MULTIPLE;
        const swing = signal.position === 'long' ? structure.lows.at(-1)?.value : structure.highs.at(-1)?.value;
        const candidate = swing === undefined ? atrStop : signal.position === 'long' ? Math.max(atrStop, swing) : Math.min(atrStop, swing);
        if (Number.isFinite(candidate) && (signal.position === 'long' ? candidate > signal.priceStopLoss : candidate < signal.priceStopLoss)) {
          await commitTrailingStopCost(symbol, candidate);
        }
      },
    },
  });

  const progressUnsubscribe = (await import('backtest-kit')).listenBacktestProgress((event) => {
    if (event.strategyName !== strategyName) return;
    const progress = Math.max(0, Math.min(95, 5 + Math.floor(event.progress * 90)));
    if (progress > lastReported) { lastReported = progress; onProgress(progress); }
  });

  let stopRequested = false;
  const cancellationPoll = setInterval(() => {
    if (!stopRequested && shouldCancel()) {
      stopRequested = true;
      void stopStrategy(input.symbol).catch(() => undefined);
    }
  }, 100);
  try {
    for await (const event of Backtest.run(input.symbol, {
      strategyName, exchangeName: `provider-${input.jobId.replace(/[^a-zA-Z0-9_-]/g, '')}`, frameName,
    })) {
      if (event.action === 'opened') opened.set(event.signal.id, event.signal);
      else if (event.action === 'closed') {
        opened.delete(event.signal.id);
        closedEvents.push({ event: timeStoppedSignals.has(event.signal.id) ? { ...event, closeReason: 'time-stop' as const } : event,
          signal: event.signal });
      } else if (event.action === 'cancelled') opened.delete(event.signal.id);
      if (shouldCancel()) await stopStrategy(input.symbol);
    }
  } finally {
    clearInterval(cancellationPoll);
    progressUnsubscribe();
  }
  if (shouldCancel()) return { cancelled: true as const };
  return { cancelled: false as const, result: buildResult(input, closedEvents, opened, plans, Math.max(5, lastReported)) };
}
