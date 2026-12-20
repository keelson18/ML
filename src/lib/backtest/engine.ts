import type { Candle, Signal } from '../types';

// Refactored backtest engine with portfolio tracking and multi-strategy support

export interface BacktestTrade {
  entryTime: number;
  exitTime: number;
  entryPrice: number;
  exitPrice: number;
  side: 'buy' | 'sell';
  size: number;
  pnl: number;
  pnlPct: number;
  strategy: string;
  strategyId?: string;
  strategyVersion?: string;
  reason: string;
}

export interface BacktestResult {
  trades: BacktestTrade[];
  equity: number[];
  metrics: {
    totalReturn: number;
    maxDrawdown: number;
    winRate: number;
    totalTrades: number;
  };
}

export function runBacktest(
  candles: Candle[],
  signalFn: (c: Candle[]) => Signal[],
  initialCapital = 10000,
  holdBars = 5,
  feeRate = 0.001,
  slippageRate = 0.0005,
): BacktestResult {
  const trades: BacktestTrade[] = [];
  const equity: number[] = [initialCapital];
  let capital = initialCapital;
  const minCandles = 60;

  if (!Number.isFinite(initialCapital) || initialCapital <= 0 || !Number.isInteger(holdBars) || holdBars < 1) {
    throw new Error('Initial capital and holding period must be positive values.');
  }
  if (!Number.isFinite(feeRate) || feeRate < 0 || feeRate >= 1 || !Number.isFinite(slippageRate) || slippageRate < 0 || slippageRate >= 1) {
    throw new Error('Fee and slippage rates must be finite values in [0, 1).');
  }
  if (candles.length < minCandles + holdBars + 2) {
    return { trades, equity, metrics: { totalReturn: 0, maxDrawdown: 0, winRate: 0, totalTrades: 0 } };
  }

  for (let i = minCandles; i < candles.length - holdBars - 1; i++) {
    const slice = candles.slice(0, i + 1);
    const signals = signalFn(slice);
    const activeSignal = signals.find((s) => s.side !== 'neutral');

    if (!activeSignal) continue;

    const entryCandle = candles[i + 1];
    const exitCandle = candles[i + holdBars + 1];
    const rawEntry = entryCandle.open;
    const rawExit = exitCandle.close;
    if (!Number.isFinite(rawEntry) || !Number.isFinite(rawExit) || rawEntry <= 0 || rawExit <= 0) continue;

    const side = activeSignal.side;
    // Apply slippage to fill prices
    const entry = side === 'buy' ? rawEntry * (1 + slippageRate) : rawEntry * (1 - slippageRate);
    const exit = side === 'buy' ? rawExit * (1 - slippageRate) : rawExit * (1 + slippageRate);
    const size = capital / entry;
    const grossPnl = size * (side === 'buy' ? exit - entry : entry - exit);
    // Charge each side on its actual executed notional; exit notional differs when price moves.
    const fees = size * (entry + exit) * feeRate;
    const pnl = grossPnl - fees;
    const pnlPct = pnl / capital;

    const tradeSide = side === 'neutral' ? 'buy' : side as 'buy' | 'sell';
    trades.push({
      entryTime: entryCandle.time,
      exitTime: exitCandle.time,
      entryPrice: entry,
      exitPrice: exit,
      side: tradeSide,
      size,
      pnl,
      pnlPct,
      strategy: activeSignal.strategy,
      strategyId: activeSignal.strategyId,
      strategyVersion: activeSignal.strategyVersion,
      reason: activeSignal.reason,
    });

    capital += pnl;
    equity.push(capital);
    i += holdBars;
  }

  const wins = trades.filter((t) => t.pnl > 0);
  const winRate = trades.length > 0 ? wins.length / trades.length : 0;
  const totalReturn = (capital - initialCapital) / initialCapital;
  let peak = initialCapital;
  let maxDrawdown = 0;
  for (const value of equity) {
    peak = Math.max(peak, value);
    maxDrawdown = Math.max(maxDrawdown, (peak - value) / peak);
  }

  return {
    trades,
    equity,
    metrics: {
      totalReturn,
      maxDrawdown,
      winRate,
      totalTrades: trades.length,
    },
  };
}
