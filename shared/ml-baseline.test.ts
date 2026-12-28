import { describe, expect, it } from 'vitest';
import { calibratedExpectedMove, calibrateExpectedReturns, classificationMetrics, compareMulticlassWithBaseline, compareWithBaseline, evaluateDirectionalNetReturns, majorityClassPrediction, momentumBaselineAccuracy, purgedChronologicalSplit, rollingPurgedWalkForwardSplits } from './ml-baseline';

describe('ML held-out benchmark metrics', () => {
  it('scores the previous-candle momentum baseline against the same labels', () => {
    expect(momentumBaselineAccuracy([0.1, -0.2, 0, 0.03], [1, 0, 1, 0])).toBe(0.5);
  });

  it('reports binary accuracy, F1, and sample count', () => {
    expect(classificationMetrics([1, 1, 0, 0], [1, 0, 0, 0])).toEqual({ accuracy: 0.75, f1: 2 / 3, samples: 4 });
  });

  it('requires a large paired holdout and meaningful paired evidence before declaring a baseline win', () => {
    const labels = Array<number>(120).fill(1);
    const baseline = Array<number>(120).fill(0);
    const model = labels.map((_, index) => index < 70 ? 1 : 0);
    const comparison = compareWithBaseline(model, baseline, labels);
    expect(comparison).toMatchObject({ modelWins: 70, baselineWins: 0, discordantPairs: 70, beatsBaseline: true });
    expect(comparison.modelWinsLowerBound).toBeGreaterThan(0.5);

    expect(compareWithBaseline(model.slice(0, 99), baseline.slice(0, 99), labels.slice(0, 99)).beatsBaseline).toBe(false);
    const inconclusiveModel = labels.map((_, index) => index < 11 ? 1 : index < 20 ? 0 : 1);
    const inconclusiveBaseline = labels.map((_, index) => index < 11 ? 0 : index < 20 ? 1 : 1);
    expect(compareWithBaseline(inconclusiveModel, inconclusiveBaseline, labels).beatsBaseline).toBe(false);
  });

  it('builds a majority-class baseline from training labels only with deterministic ties', () => {
    expect(majorityClassPrediction([0, 1, 1, 2, 1])).toBe(1);
    expect(majorityClassPrediction([0, 0, 1, 1, 2])).toBe(1);
    expect(majorityClassPrediction([2, 2, 0])).toBe(2);
    expect(() => majorityClassPrediction([])).toThrow(/non-empty/);
    expect(() => majorityClassPrediction([0, 3])).toThrow(/SELL\/NO_TRADE\/BUY/);
  });

  it('benchmarks three-class BUY, SELL and NO_TRADE predictions with a Wilson lower bound', () => {
    const labels = Array.from({ length: 150 }, (_, index) => index % 3);
    const model = [...labels];
    const baseline = labels.map((label, index) => index < 30 ? (label + 1) % 3 : label);
    const comparison = compareMulticlassWithBaseline(model, baseline, labels);
    expect(comparison).toMatchObject({
      modelWins: 30,
      baselineWins: 0,
      discordantPairs: 30,
      modelAccuracy: 1,
      baselineAccuracy: 0.8,
      beatsBaseline: true,
    });
    expect(comparison.modelWinsLowerBound).toBeGreaterThan(0.5);
    expect(compareMulticlassWithBaseline(model.slice(0, 99), baseline.slice(0, 99), labels.slice(0, 99)).beatsBaseline).toBe(false);
    expect(() => compareMulticlassWithBaseline([3], [1], [1])).toThrow(/Three-class/);
  });

  it('evaluates BUY and SELL forward returns after two-sided fees, spread and slippage', () => {
    const result = evaluateDirectionalNetReturns(
      [2, 0, 1],
      [0.01, -0.02, 0.5],
      { feeRatePerSide: 0.001, spreadRateRoundTrip: 0.002, slippageRatePerSide: 0.0005 },
    );
    expect(result.samples).toBe(2);
    expect(result.roundTripCostRate).toBeCloseTo(0.005, 12);
    expect(result.expectedNetReturnPct).toBeCloseTo(1.0, 10);
    expect(evaluateDirectionalNetReturns([1], [0.01], {
      feeRatePerSide: 0, spreadRateRoundTrip: 0, slippageRatePerSide: 0,
    }).expectedNetReturnPct).toBeNull();
    expect(() => evaluateDirectionalNetReturns([2], [0.01], {
      feeRatePerSide: 1, spreadRateRoundTrip: 0, slippageRatePerSide: 0,
    })).toThrow(/Execution cost rates/);
  });

  it('rejects invalid paired benchmark samples', () => {
    expect(() => compareWithBaseline([1], [], [1])).toThrow(/same length/);
    expect(() => compareWithBaseline([2], [1], [1])).toThrow(/binary/);
    expect(() => compareWithBaseline([], [], [])).toThrow(/empty test set/);
  });

  it('purges forward-label windows across train, validation, and test boundaries', () => {
    const split = purgedChronologicalSplit(Array.from({ length: 95 }, (_, index) => index), 100, 5);
    expect(split.train.every((row) => row + 5 < split.trainBoundary)).toBe(true);
    expect(split.validation.every((row) => row >= split.trainBoundary && row + 5 < split.testBoundary)).toBe(true);
    expect(split.test.every((row) => row >= split.testBoundary)).toBe(true);
    expect(split.train.at(-1)).toBe(64);
    expect(split.validation.at(-1)).toBe(79);
  });

  it('rejects duplicate and out-of-order sample indices before splitting', () => {
    expect(() => purgedChronologicalSplit([10, 10, 11], 100, 5)).toThrow(/strictly increasing/);
    expect(() => purgedChronologicalSplit([11, 10], 100, 5)).toThrow(/strictly increasing/);
  });

  it('creates expanding purged walk-forward folds with disjoint test windows', () => {
    const folds = rollingPurgedWalkForwardSplits(Array.from({ length: 995 }, (_, index) => index), 1000, 5);
    expect(folds).toHaveLength(4);
    expect(folds[0]).toMatchObject({ fold: 1, trainEnd: 500, validationEnd: 600, testEnd: 700 });
    expect(folds[3]).toMatchObject({ fold: 4, trainEnd: 800, validationEnd: 900, testEnd: 1000 });
    for (const fold of folds) {
      expect(fold.train.every((row) => row + 5 < fold.trainEnd)).toBe(true);
      expect(fold.validation.every((row) => row >= fold.trainEnd && row + 5 < fold.validationEnd)).toBe(true);
      expect(fold.test.every((row) => row >= fold.validationEnd && row + 5 < fold.testEnd)).toBe(true);
    }
    const testRows = folds.flatMap((fold) => fold.test);
    expect(new Set(testRows).size).toBe(testRows.length);
  });

  it('rejects invalid walk-forward configuration and empty folds', () => {
    expect(() => rollingPurgedWalkForwardSplits([10, 9], 100, 5)).toThrow(/strictly increasing/);
    expect(() => rollingPurgedWalkForwardSplits([10], 100, 5, { folds: 0 })).toThrow(/valid/);
    expect(() => rollingPurgedWalkForwardSplits([10, 20], 100, 5, { initialTrainFraction: 0.95, validationFraction: 0.1 })).toThrow(/valid/);
  });

  it('calibrates signed forward returns on validation probabilities and withholds sparse buckets', () => {
    const buckets = calibrateExpectedReturns(
      [...Array(10).fill(0.2), ...Array(3).fill(0.5), ...Array(10).fill(0.8)],
      [...Array(10).fill(0.01), ...Array(3).fill(-0.02), ...Array(10).fill(-0.03)],
    );
    expect(calibratedExpectedMove(0.2, buckets)).toBeCloseTo(1);
    expect(calibratedExpectedMove(0.5, buckets)).toBeNull();
    expect(calibratedExpectedMove(0.8, buckets)).toBeCloseTo(-3);
  });

  it('rejects mismatched and empty evaluation sets', () => {
    expect(() => momentumBaselineAccuracy([0.1], [])).toThrow(/same length/);
    expect(() => classificationMetrics([], [])).toThrow(/empty test set/);
  });
});
