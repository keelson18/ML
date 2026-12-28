// Metric fixtures use small hand-calculated values so report formulas remain reviewable.
import { describe, expect, it } from 'vitest';
import type { BacktestRequest, BacktestResult } from '../../lib/backend-api';
import { backtestVerdict, buildBacktestReport, safeBacktestCsvCell } from './backtest-report';

const request: BacktestRequest = { strategy: 'trend-pullback', symbol: 'BTCUSD', timeframe: '15m',
  start: new Date(0).toISOString(), end: new Date(3_600_000).toISOString(), initialEquity: 1_000, riskPercent: 0.5,
  feeRate: 0, slippageRate: 0, stopAtrMultiple: 1, targetR: 2, trailingStopEnabled: true, timeStopBars: 96 };
const trade = (id: string, pnlAfterCosts: number, rMultipleAfterCosts: number, entryTime: number, exitTime: number) => ({
  positionId: id, planId: id, symbol: 'BTCUSD', entryTime, exitTime, entryPrice: 100, exitPrice: 100,
  quantity: 1, barsHeld: 2, fees: 0, slippage: 0, pnlAfterCosts, rMultipleAfterCosts, maeR: -1, mfeR: 1,
  exitReason: 'target', exits: [],
});
const result = { datasetId: 'fixture', configHash: 'config', engineVersions: {}, barsProcessed: 3,
  trades: [trade('win', 100, 1, 900, 1800), trade('loss', -200, -1, 1800, 2700)], openPositions: [],
  equityCurve: [
    { barIndex: 0, time: 900, balance: 1_000, equity: 1_000, unrealizedPnl: 0, missingMarkSymbols: [] },
    { barIndex: 1, time: 1800, balance: 1_100, equity: 1_100, unrealizedPnl: 0, missingMarkSymbols: [] },
    { barIndex: 2, time: 2700, balance: 900, equity: 900, unrealizedPnl: 0, missingMarkSymbols: [] },
  ], finalPlans: [], shadowSignals: [], source: { provider: 'fixture', sourceInstrument: 'BTC/USD', dataHash: 'hash',
    codeRevision: 'test', range: { start: 900, end: 2700 }, coverage: { '15m': { start: 900, end: 2700,
      bars: 3, warmupBars: 0, gaps: 0, flatBars: 0, volumeProvided: true } }, barsTested: 3,
    priceCandles: [900, 1800, 2700].map((time, index) => ({ time, open: 100, high: 100, low: 90, close: [100, 110, 95][index]!, volume: 1 })) } } as unknown as BacktestResult;

describe('server backtest report formulas', () => {
  // CSV exports cannot turn a trade reason beginning with a formula marker into a spreadsheet formula.
  it('neutralizes formula-leading CSV cells and escapes quotes', () => {
    expect(safeBacktestCsvCell('=1+1')).toBe('"\'=1+1"');
    expect(safeBacktestCsvCell('normal "text"')).toBe('"normal ""text"""');
  });

  // Marked-to-market drawdown includes the deposit baseline and every replay bar.
  it('calculates net return and equity drawdown from the same period', () => {
    const report = buildBacktestReport(result, request);
    expect(report.netReturn).toBeCloseTo(-0.1);
    expect(report.maxDrawdown).toBeCloseTo(200 / 1100);
    expect(report.buyHoldReturn).toBeCloseTo(-0.05);
    expect(report.buyHoldDrawdown).toBeCloseTo(150 / 1100);
  });

  // Partial exits still count as one position-level trade and profit factor uses after-cost outcomes.
  it('reports position trade counts, expectancy, payoff, and cost totals', () => {
    const report = buildBacktestReport(result, request);
    expect(report.tradeCount).toBe(2);
    expect(report.winRate).toBe(0.5);
    expect(report.expectancyR).toBe(0);
    expect(report.expectedPayoff).toBe(-50);
    expect(report.profitFactor).toBe(0.5);
    expect(report.recoveryFactor).toBeCloseTo(-0.5);
  });

  it('charges the configured full spread on both sides of the buy-and-hold reference', () => {
    const withSpread = { ...result, assumptions: { spread: { type: 'absolute', value: 2 } } } as unknown as BacktestResult;
    const withoutSpread = buildBacktestReport(result, request);
    const spreadAdjusted = buildBacktestReport(withSpread, request);
    expect(spreadAdjusted.buyHoldReturn).toBeLessThan(withoutSpread.buyHoldReturn ?? 0);
  });

  // A small sample is never described as ready for forward testing.
  it('explains the minimum sample when trades are too few', () => {
    expect(backtestVerdict(buildBacktestReport(result, request), 30).title).toBe('Too few trades');
  });
});
