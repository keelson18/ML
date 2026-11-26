// Robustness fixtures assert deterministic estimates and keep scenario labels tied to their assumptions.
import { describe, expect, it } from 'vitest';
import type { BacktestRequest, BacktestResult } from '../../lib/backend-api';
import { buildRobustnessSummary } from './backtest-robustness';

const request: BacktestRequest = { strategy: 'trend-pullback', symbol: 'BTCUSD', timeframe: '15m',
  start: '2026-01-01T00:00:00.000Z', end: '2026-01-03T00:00:00.000Z', initialEquity: 1000, riskPercent: 0.5,
  feeRate: 0.001, slippageRate: 0.0005, stopAtrMultiple: 1, targetR: 2, trailingStopEnabled: true, timeStopBars: 96 };
const result = { datasetId: '12345678-fixture', source: { range: { start: 100, end: 200 } }, trades: [
  { rMultipleAfterCosts: 1, entryTime: 120, fees: 1, slippage: 0.5 }, { rMultipleAfterCosts: -0.5, entryTime: 180, fees: 1, slippage: 0.5 },
], equityCurve: [
  { time: 120, equity: 1000 }, { time: 140, equity: 1100 }, { time: 160, equity: 1050 }, { time: 180, equity: 1150 },
], openPositions: [] } as unknown as BacktestResult;

describe('backtest robustness summaries', () => {
  // Same dataset and trades must return the same seeded bootstrap interval.
  it('produces repeatable trade-resampling estimates and a date split', () => {
    const first = buildRobustnessSummary(result, request);
    expect(first).toEqual(buildRobustnessSummary(result, request));
    expect(first.bootstrap?.samples).toBe(2);
    expect(first.split.inSampleTrades).toBe(1);
    expect(first.split.outOfSampleTrades).toBe(1);
    expect(first.split.inSampleReturn).toBeCloseTo(0.1);
    expect(first.split.outOfSampleReturn).toBeCloseTo(1150 / 1050 - 1);
  });

});
