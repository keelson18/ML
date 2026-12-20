import { describe, expect, it } from 'vitest';
import type { Candle, Timeframe } from '../../../src/lib/types';
import { aggregateMarketRegimeCohorts, runResearchReplay, runResearchWalkForward, summarizeRegimeCohorts, type ResearchSeriesSnapshot } from './research-run';

// Synthetic OHLCV is used only as deterministic unit-test input; the API runner fetches provider data itself.
function series(timeframe: Timeframe, count: number, stepSeconds: number): ResearchSeriesSnapshot {
  const candles = Array.from({ length: count }, (_, index): Candle => {
    const close = 100 + index * 0.05;
    return { time: 1_700_000_000 + index * stepSeconds, open: close - 0.02, high: close + 0.1, low: close - 0.1, close, volume: 100 + index };
  });
  return { timeframe, provider: 'unit-fixture', dataVersion: `${timeframe}-fixture-v1`, fetchedAt: 1_800_000_000_000, candles };
}

function input(overrides: Partial<Parameters<typeof runResearchReplay>[0]> = {}) {
  return {
    symbol: 'BTCUSD', triggerTimeframe: '15m' as const,
    series: [series('15m', 220, 900), series('1h', 100, 3_600), series('4h', 60, 14_400), series('1d', 60, 86_400)],
    trainingEndIndex: 100, testStartIndex: 120, experimentCreatedAt: '2026-01-01T00:00:00.000Z',
    feeRate: 0.001, slippageRate: 0.0005, codeRevision: 'test-revision',
    ...overrides,
  };
}

describe('server research replay artifact', () => {
  it('replays deterministically and binds exact provider series, costs, split and versions', () => {
    const first = runResearchReplay(input({ randomRuns: 8 }));
    const second = runResearchReplay(input({ randomRuns: 8 }));
    expect(first).toEqual(second);
    expect(first.datasetId).toMatch(/^research:[a-f0-9]{64}$/);
    expect(first.costs).toEqual({ feeRate: 0.001, slippageRate: 0.0005 });
    expect(first.split).toMatchObject({ trainingEndIndex: 100, testStartIndex: 120 });
    expect(first.snapshot.map((item) => item.candles.length)).toEqual([220, 100, 60, 60]);
    expect(first.validation.promotionEligible).toBe(false);
    expect(first.pipelineVersion).toBe('chronological-paper-replay-v6-regime-exposure');
    expect(first.marketType).toBe('crypto');
    expect(first.engineVersions['market-regime-cohort']).toBeTruthy();
    expect(first.metrics.netReturnPct).toBeTypeOf('number');
    expect(first.metrics.maxDrawdownPct).toBeTypeOf('number');
    expect(first.baselines.buyAndHoldReturnPct).not.toBeNull();
    expect(first.baselines.buyAndHoldMaxDrawdownPct).not.toBeNull();
    const holdoutBars = input().series[0]!.candles;
    const holdEntry = holdoutBars[122]!;
    const holdExit = holdoutBars.at(-1)!;
    const expectedHoldReturn = ((holdExit.close * (1 - 0.0005) * (1 - 0.001))
      / (holdEntry.open * (1 + 0.0005) * (1 + 0.001)) * (1 - 1e-12) - 1) * 100;
    expect(first.baselines.buyAndHoldReturnPct).toBeCloseTo(expectedHoldReturn, 8);
    expect(first.baselines.randomEntryReturnPct).toBeNull();
    expect(first.baselines.randomEntryMaxDrawdownPct).toBeNull();
    expect(first.baselines.randomRuns).toBe(8);
    expect(first.replay.equityCurve.length).toBeGreaterThan(0);
    expect(first.validation.reasons).toContain('Seeded random-entry baseline is unavailable: no valid planner exit geometry or complete marked runs.');
  });

  it('groups after-cost trade outcomes by regime known at the plan creation bar', () => {
    const bars = series('15m', 100, 900).candles;
    const result = summarizeRegimeCohorts({
      symbol: 'BTCUSD', timeframe: '15m', bars, testStartIndex: 50,
      plans: [{ id: 'plan-win', createdAtBar: 75 }, { id: 'plan-loss', createdAtBar: 75 },
        { id: 'training-plan', createdAtBar: 40 }],
      trades: [{ planId: 'plan-win', rMultipleAfterCosts: 2 }, { planId: 'plan-loss', rMultipleAfterCosts: -1 },
        { planId: 'training-plan', rMultipleAfterCosts: 5 }],
    });
    const asOfCreationOnly = summarizeRegimeCohorts({
      symbol: 'BTCUSD', timeframe: '15m', bars: bars.slice(0, 76), testStartIndex: 50,
      plans: [{ id: 'plan-win', createdAtBar: 75 }, { id: 'plan-loss', createdAtBar: 75 }],
      trades: [{ planId: 'plan-win', rMultipleAfterCosts: 2 }, { planId: 'plan-loss', rMultipleAfterCosts: -1 }],
    });
    const tradedCohort = result.find((cohort) => cohort.tradeCount === 2);
    expect(tradedCohort).toMatchObject({ exposureBars: expect.any(Number), tradeCount: 2, netR: 1, expectancyR: 0.5, profitFactor: 2 });
    expect(tradedCohort?.regime).toBe(asOfCreationOnly.find((cohort) => cohort.tradeCount === 2)?.regime);
    expect(result.reduce((sum, cohort) => sum + cohort.exposureBars, 0)).toBe(50);
  });

  it('records regimes as holdout exposure even when no completed trade belongs to them', () => {
    const result = summarizeRegimeCohorts({ symbol: 'BTCUSD', timeframe: '15m',
      bars: series('15m', 100, 900).candles, testStartIndex: 50, trades: [], plans: [] });
    expect(result.length).toBeGreaterThan(0);
    expect(result.every((cohort) => cohort.exposureBars > 0 && cohort.tradeCount === 0 && cohort.expectancyR === null)).toBe(true);
    expect(result.reduce((sum, cohort) => sum + cohort.exposureBars, 0)).toBe(50);
  });

  it('aggregates immutable run cohorts by market class and regime using trade-weighted expectancy', () => {
    const result = aggregateMarketRegimeCohorts([
      { marketType: 'crypto', cohorts: [{ regime: 'trending', exposureBars: 80, tradeCount: 2, netR: 1, expectancyR: 0.5, profitFactor: 2 }] },
      { marketType: 'crypto', cohorts: [{ regime: 'trending', exposureBars: 40, tradeCount: 4, netR: -1, expectancyR: -0.25, profitFactor: 0.5 }] },
      { marketType: 'forex', cohorts: [{ regime: 'trending', exposureBars: 30, tradeCount: 3, netR: 1.5, expectancyR: 0.5, profitFactor: 2 }] },
    ]);
    expect(result).toEqual([
      { marketType: 'crypto', regime: 'trending', runs: 2, exposureBars: 120, tradeCount: 6, netR: 0, expectancyR: 0 },
      { marketType: 'forex', regime: 'trending', runs: 1, exposureBars: 30, tradeCount: 3, netR: 1.5, expectancyR: 0.5 },
    ]);
  });

  it('changes dataset identity when a provider correction changes one candle', () => {
    const original = input();
    const corrected = input({ series: original.series.map((item, index) => index === 0
      ? { ...item, candles: item.candles.map((candle, candleIndex) => candleIndex === 150 ? { ...candle, close: candle.close + 0.01 } : candle) }
      : item) });
    expect(runResearchReplay(corrected).datasetId).not.toBe(runResearchReplay(original).datasetId);
  });

  it('rejects overlapping splits, incomplete provider provenance, and unversioned code', () => {
    expect(() => runResearchReplay(input({ testStartIndex: 100 }))).toThrow('boundaries are invalid');
    expect(() => runResearchReplay(input({ codeRevision: 'unknown' }))).toThrow('source revision is required');
    expect(() => runResearchReplay(input({ series: [series('15m', 220, 900), series('4h', 60, 14_400)] }))).toThrow('requires provider data');
  });

  it('runs disjoint chronological folds and reports only after-cost holdout metrics', () => {
    const result = runResearchWalkForward({ ...input(), foldCount: 2, testEndIndex: 219 });
    expect(result.pipelineVersion).toBe('chronological-walk-forward-v1');
    expect(result.forwardValidated).toBe(false);
    expect(result.folds).toHaveLength(2);
    expect(result.folds[0]!.testEndIndex + 1).toBe(result.folds[1]!.testStartIndex);
    expect(result.folds[1]!.trainingEndIndex + 1).toBe(result.folds[1]!.testStartIndex);
    expect(result.aggregate).toMatchObject({ foldCount: 2 });
    expect(result.aggregate.netR).toBeCloseTo(result.folds.reduce((sum, fold) => sum + fold.netR, 0));
  });

  it('keeps walk-forward fold results bounded by their configured end even when later bars exist', () => {
    const original = input();
    const originalResult = runResearchWalkForward({ ...original, foldCount: 2, testEndIndex: 219 });
    const laterBars = original.series.map((item, index) => index === 0
      ? { ...item, candles: [...item.candles, ...series('15m', 10, 900).candles.map((candle, offset) => ({
        ...candle, time: item.candles.at(-1)!.time + (offset + 1) * 900,
      }))] } : item);
    const withFuture = runResearchWalkForward({ ...original, series: laterBars, foldCount: 2, testEndIndex: 219 });
    expect(withFuture.folds).toEqual(originalResult.folds);
  });

  it('rejects mixed-provider timeframes and duplicate timeframe series', () => {
    const source = input();
    const mixed = source.series.map((item, index) => index === 1 ? { ...item, provider: 'another-provider' } : item);
    expect(() => runResearchReplay(input({ series: mixed }))).toThrow('one provider');
    const duplicate = [...source.series, source.series[0]!];
    expect(() => runResearchReplay(input({ series: duplicate }))).toThrow('duplicate timeframe');
  });

  // Cancellation remains responsive between seeded random replay iterations.
  it('checks cancellation before starting the next random-entry replay', () => {
    expect(() => runResearchReplay(input({ randomRuns: 8, shouldCancel: () => true }))).toThrow('Paper replay was cancelled.');
  });
});
