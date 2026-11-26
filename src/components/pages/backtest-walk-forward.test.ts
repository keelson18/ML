// Walk-forward fixtures verify strict chronology and a bounded training-only parameter grid.
import { describe, expect, it } from 'vitest';
import type { BacktestRequest } from '../../lib/backend-api';
import { makeCostSensitivityScenarios, makeWalkForwardPlan } from './backtest-walk-forward';

const request: BacktestRequest = { strategy: 'trend-pullback', symbol: 'BTCUSD', timeframe: '15m',
  start: '2026-01-01T00:00:00.000Z', end: '2026-03-02T00:00:00.000Z', initialEquity: 1000, riskPercent: 0.5,
  feeRate: 0.001, slippageRate: 0.0005, stopAtrMultiple: 1, targetR: 2, trailingStopEnabled: true, timeStopBars: 96 };

describe('single-split walk-forward plan', () => {
  // Only the earlier half receives parameter variants; the later half has a fixed selected configuration.
  it('builds three bounded training candidates and a non-overlapping test start', () => {
    const plan = makeWalkForwardPlan(request);
    expect(plan.candidates).toHaveLength(3);
    expect(plan.candidates.every((candidate) => candidate.end === plan.testStart)).toBe(true);
    expect(plan.candidates.map((candidate) => candidate.stopAtrMultiple)).toEqual([0.75, 1, 1.25]);
  });

  // Too-short ranges are rejected instead of silently producing a meaningless split.
  it('rejects ranges too short for both windows', () => {
    expect(() => makeWalkForwardPlan({ ...request, end: '2026-01-10T00:00:00.000Z' })).toThrow('at least 20 days');
  });

  // Cost scenario requests respect the API's validation bounds and retain the baseline separately.
  it('creates only distinct cost scenarios within server limits', () => {
    expect(makeCostSensitivityScenarios(request).map(({ multiplier }) => multiplier)).toEqual([0.5, 2]);
    expect(makeCostSensitivityScenarios({ ...request, feeRate: 0.05, slippageRate: 0.05 })).toEqual([
      { multiplier: 0.5, feeRate: 0.025, slippageRate: 0.025 },
    ]);
  });
});
