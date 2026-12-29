import { describe, expect, it } from 'vitest';
import { labelThreeClass } from './ml-features';
import { MTF_FEATURE_SCHEMA_V1 } from './ml-mtf-features';
import { applyTemperatureScaling, fitTemperatureScaling, groupedPredictionMetrics, predictSoftmax, predictionMetrics, probabilityMetrics, softmax, trainSoftmax } from './ml-multiclass';

describe('versioned three-class prediction foundation', () => {
  it('retains SELL, neutral and BUY outcomes at the threshold boundaries', () => {
    expect([labelThreeClass(-0.02, 0.01), labelThreeClass(0.01, 0.01), labelThreeClass(0.02, 0.01)]).toEqual([0, 1, 2]);
  });

  it('computes stable probabilities for extreme logits', () => {
    const result = softmax([10000, 9999, -10000]);
    expect(result.every(Number.isFinite)).toBe(true);
    expect(result.reduce((sum, value) => sum + value, 0)).toBeCloseTo(1);
  });

  it('trains deterministic three-class models and rejects absent classes', () => {
    const x = [[-2], [-1], [0], [0.2], [1], [2]];
    const y = [0, 0, 1, 1, 2, 2];
    const first = trainSoftmax(x, y, 100, 0.1);
    expect(trainSoftmax(x, y, 100, 0.1)).toEqual(first);
    expect(predictSoftmax(first, [0]).reduce((sum, value) => sum + value, 0)).toBeCloseTo(1);
    expect(first.classCounts).toEqual([2, 2, 2]);
    expect(() => trainSoftmax(x, [0, 0, 0, 0, 2, 2])).toThrow('All three classes');
  });


  it('balances regime contributions using only the supplied training groups', () => {
    const features = [[0], [1], [2], [3], [4], [5]];
    const labels = [0, 0, 1, 1, 2, 2];
    const groups = ['trend', 'trend', 'trend', 'range', 'range', 'range'];
    const model = trainSoftmax(features, labels, 20, 0.05, 'test-regime-schema', groups);
    expect(model.classCounts).toEqual([2, 2, 2]);
    expect(model.weights.flat().every(Number.isFinite)).toBe(true);
    expect(() => trainSoftmax(features, labels, 20, 0.05, 'test-regime-schema', ['trend'])).toThrow(/matching the training rows/);
  });

  it('reports classification and probability quality separately for each market regime', () => {
    const metrics = groupedPredictionMetrics(
      ['bullish:normal', 'bullish:normal', 'ranging:high-vol', 'ranging:high-vol'],
      [2, 1, 0, 1],
      [[0.05, 0.05, 0.9], [0.1, 0.8, 0.1], [0.8, 0.1, 0.1], [0.1, 0.8, 0.1]],
      [2, 1, 0, 2],
    );
    expect(metrics['bullish:normal']).toMatchObject({ samples: 2, accuracy: 1 });
    expect(metrics['ranging:high-vol']?.samples).toBe(2);
    expect(metrics['ranging:high-vol']?.brierScore).toBeGreaterThan(0);
    expect(() => groupedPredictionMetrics(['trend'], [2, 1], [[0.1, 0.1, 0.8], [0.1, 0.8, 0.1]], [2, 1])).toThrow(/matching non-empty/);
  });

  it('binds model artifacts to the feature schema used during training', () => {
    const model = trainSoftmax([[-2, 0], [-1, 0], [0, 1], [0.2, 1], [1, 2], [2, 2]], [0, 0, 1, 1, 2, 2], 100, 0.1, MTF_FEATURE_SCHEMA_V1);
    expect(model.featureSchemaVersion).toBe(MTF_FEATURE_SCHEMA_V1);
    expect(predictSoftmax(model, [0, 1]).reduce((sum, value) => sum + value, 0)).toBeCloseTo(1);
  });

  it('fits temperature scaling only with sufficient balanced validation examples', () => {
    const probabilities: Array<[number, number, number]> = [];
    const labels: number[] = [];
    for (let i = 0; i < 120; i += 1) {
      const label = i % 3;
      labels.push(label);
      probabilities.push(label === 0 ? [0.8, 0.1, 0.1] : label === 1 ? [0.1, 0.8, 0.1] : [0.1, 0.1, 0.8]);
    }
    const fitted = fitTemperatureScaling(probabilities, labels);
    expect(fitted.samples).toBe(120);
    expect(fitted.nllAfter).not.toBeNull();
    expect(fitted.nllBefore).not.toBeNull();
    expect(fitted.temperature).toBeGreaterThan(0);
    const calibrated = applyTemperatureScaling([0.8, 0.1, 0.1], fitted.temperature);
    expect(calibrated.reduce((sum, value) => sum + value, 0)).toBeCloseTo(1);
    expect(calibrated[0]).toBeGreaterThan(calibrated[1]);
  });

  it('withholds calibration when a validation class has too few examples', () => {
    const result = fitTemperatureScaling([[0.8, 0.1, 0.1], [0.1, 0.8, 0.1], [0.1, 0.1, 0.8]], [0, 0, 1]);
    expect(result.calibrated).toBe(false);
    expect(result.method).toBeNull();
    expect(result.temperature).toBe(1);
  });

  it('reports multiclass Brier score and log loss for held-out probabilities', () => {
    const result = probabilityMetrics([[0.9, 0.05, 0.05], [0.1, 0.8, 0.1]], [0, 1]);
    expect(result.samples).toBe(2);
    expect(result.brierScore).toBeGreaterThanOrEqual(0);
    expect(result.brierScore).toBeLessThan(0.1);
    expect(result.logLoss).toBeGreaterThan(0);
    expect(result.logLoss).toBeLessThan(0.2);
  });

  it('rejects malformed probability rows and labels', () => {
    expect(() => probabilityMetrics([[0.5, 0.5, 0]], [3])).toThrow();
    expect(() => probabilityMetrics([], [])).toThrow();
  });

  it('reports per-class metrics and confusion matrix', () => {
    const result = predictionMetrics([0, 2, 2], [0, 1, 2]);
    expect(result.confusion[1]).toEqual([0, 0, 1]);
    expect(result.perClass).toHaveLength(3);
    expect(result.samples).toBe(3);
  });
});
