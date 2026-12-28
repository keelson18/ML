import type { ExecutionCostAssumptions } from './ml-baseline';

export interface HistoricalBacktestInput {
  /** SELL=0, NO_TRADE=1, BUY=2. Signals must be generated without future candles. */
  predictions: number[];
  /** Close-to-close signed forward return over exactly the configured horizon, as a fraction. */
  forwardReturns: number[];
  /** Optional already-directional returns from executable bid/ask prices; spread must then be zero in costs. */
  directionalForwardReturns?: { buy: number[]; sell: number[] };
  /** Regime label known at entry time, e.g. trend, range, high-volatility. */
  regimes: string[];
  horizonBars: number;
  costs: ExecutionCostAssumptions;
  /** Optional chronological candle index; used to reject gaps and overlapping samples. */
  sampleIndices?: number[];
}

export interface BacktestBucket {
  trades: number;
  wins: number;
  losses: number;
  netReturnPct: number;
  averageNetReturnPct: number;
  winRatePct: number;
}

export interface HistoricalBacktestResult {
  trades: number;
  buyTrades: number;
  sellTrades: number;
  skippedSignalsWhileInPosition: number;
  wins: number;
  losses: number;
  winRatePct: number;
  netReturnPct: number;
  averageNetReturnPct: number;
  profitFactor: number | null;
  maxDrawdownPct: number;
  roundTripCostPct: number;
  byRegime: Record<string, BacktestBucket>;
  byDirection: Record<'BUY' | 'SELL', BacktestBucket>;
}

/**
 * Conservative fixed-horizon, one-position-at-a-time simulator.
 * Each trade uses the supplied forward return at its entry; new entries are
 * ignored until the previous horizon has elapsed. Returns compound sequentially.
 */
export function runHistoricalBacktest(input: HistoricalBacktestInput): HistoricalBacktestResult {
  const { predictions, forwardReturns, regimes, horizonBars, costs, sampleIndices, directionalForwardReturns } = input;
  if (!Number.isInteger(horizonBars) || horizonBars < 1) throw new Error('Backtest horizon must be a positive integer.');
  if (predictions.length !== forwardReturns.length || predictions.length !== regimes.length
    || (directionalForwardReturns && (directionalForwardReturns.buy.length !== predictions.length || directionalForwardReturns.sell.length !== predictions.length))) {
    throw new Error('Predictions, forward returns and regimes must have equal lengths.');
  }
  if (sampleIndices && (sampleIndices.length !== predictions.length
    || sampleIndices.some((value, index) => !Number.isSafeInteger(value) || value < 0
      || (index > 0 && value <= sampleIndices[index - 1]!)))) {
    throw new Error('Backtest sample indices must be unique, increasing safe integers.');
  }
  if (predictions.some((value) => !Number.isInteger(value) || value < 0 || value > 2)
    || forwardReturns.some((value) => !Number.isFinite(value) || value <= -1)
    || (directionalForwardReturns && [...directionalForwardReturns.buy, ...directionalForwardReturns.sell].some((value) => !Number.isFinite(value) || value <= -1))
    || regimes.some((value) => typeof value !== 'string' || !value.trim())) {
    throw new Error('Backtest signals, returns and regime labels must be valid and finite.');
  }
  const rates = [costs.feeRatePerSide, costs.spreadRateRoundTrip, costs.slippageRatePerSide];
  if (rates.some((rate) => !Number.isFinite(rate) || rate < 0 || rate >= 1)) {
    throw new Error('Backtest execution cost rates must be finite fractions in [0, 1).');
  }
  const roundTripCost = costs.feeRatePerSide * 2 + costs.spreadRateRoundTrip + costs.slippageRatePerSide * 2;
  let equity = 1;
  let peak = 1;
  let maxDrawdown = 0;
  let wins = 0;
  let losses = 0;
  let buyTrades = 0;
  let sellTrades = 0;
  let skippedSignalsWhileInPosition = 0;
  let grossWins = 0;
  let grossLosses = 0;
  const tradeReturns: number[] = [];
  const buckets = new Map<string, { returns: number[]; wins: number; losses: number }>();
  const directionBuckets = new Map<'BUY' | 'SELL', { returns: number[]; wins: number; losses: number }>([
    ['BUY', { returns: [], wins: 0, losses: 0 }], ['SELL', { returns: [], wins: 0, losses: 0 }],
  ]);
  for (let index = 0; index < predictions.length;) {
    const prediction = predictions[index]!;
    if (prediction === 1) { index += 1; continue; }
    const signedReturn = directionalForwardReturns
      ? (prediction === 2 ? directionalForwardReturns.buy[index]! : directionalForwardReturns.sell[index]!)
      : (prediction === 2 ? forwardReturns[index]! : -forwardReturns[index]!);
    const netReturn = (1 + signedReturn) * (1 - roundTripCost) - 1;
    if (!Number.isFinite(netReturn) || netReturn <= -1) throw new Error('Backtest produced an invalid net trade return.');
    tradeReturns.push(netReturn);
    if (prediction === 2) buyTrades += 1; else sellTrades += 1;
    if (netReturn > 0) { wins += 1; grossWins += netReturn; } else { losses += 1; grossLosses += Math.abs(netReturn); }
    const regime = regimes[index]!.trim();
    const bucket = buckets.get(regime) ?? { returns: [], wins: 0, losses: 0 };
    bucket.returns.push(netReturn);
    if (netReturn > 0) bucket.wins += 1; else bucket.losses += 1;
    buckets.set(regime, bucket);
    const direction = prediction === 2 ? 'BUY' : 'SELL';
    const directionBucket = directionBuckets.get(direction)!;
    directionBucket.returns.push(netReturn);
    if (netReturn > 0) directionBucket.wins += 1; else directionBucket.losses += 1;
    equity *= 1 + netReturn;
    peak = Math.max(peak, equity);
    maxDrawdown = Math.max(maxDrawdown, (peak - equity) / peak);
    const exitIndex = sampleIndices ? sampleIndices[index]! + horizonBars : index + horizonBars;
    let next = index + 1;
    while (next < predictions.length && (sampleIndices ? sampleIndices[next]! < exitIndex : next < exitIndex)) {
      if (predictions[next] !== 1) skippedSignalsWhileInPosition += 1;
      next += 1;
    }
    index = next;
  }
  const total = tradeReturns.reduce((sum, value) => sum + value, 0);
  const byRegime: Record<string, BacktestBucket> = {};
  for (const [name, bucket] of buckets) {
    const sum = bucket.returns.reduce((acc, value) => acc + value, 0);
    byRegime[name] = {
      trades: bucket.returns.length, wins: bucket.wins, losses: bucket.losses,
      netReturnPct: (bucket.returns.reduce((acc, value) => acc * (1 + value), 1) - 1) * 100,
      averageNetReturnPct: sum / bucket.returns.length * 100,
      winRatePct: bucket.wins / bucket.returns.length * 100,
    };
  }
  const byDirection = {} as Record<'BUY' | 'SELL', BacktestBucket>;
  for (const [name, bucket] of directionBuckets) {
    const sum = bucket.returns.reduce((acc, value) => acc + value, 0);
    byDirection[name] = {
      trades: bucket.returns.length, wins: bucket.wins, losses: bucket.losses,
      netReturnPct: bucket.returns.reduce((acc, value) => acc * (1 + value), 1) * 100 - 100,
      averageNetReturnPct: bucket.returns.length ? sum / bucket.returns.length * 100 : 0,
      winRatePct: bucket.returns.length ? bucket.wins / bucket.returns.length * 100 : 0,
    };
  }
  return {
    trades: tradeReturns.length, buyTrades, sellTrades, skippedSignalsWhileInPosition,
    wins, losses, winRatePct: tradeReturns.length ? wins / tradeReturns.length * 100 : 0,
    netReturnPct: (equity - 1) * 100,
    averageNetReturnPct: tradeReturns.length ? total / tradeReturns.length * 100 : 0,
    profitFactor: grossLosses > 0 ? grossWins / grossLosses : grossWins > 0 ? null : 0,
    maxDrawdownPct: maxDrawdown * 100,
    roundTripCostPct: roundTripCost * 100,
    byRegime, byDirection,
  };
}
