import { describe, expect, it } from 'vitest';
import { labelThreeClass } from './ml-features';
import { predictSoftmax, predictionMetrics, softmax, trainSoftmax } from './ml-multiclass';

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

  it('reports per-class metrics and confusion matrix', () => {
    const result = predictionMetrics([0, 2, 2], [0, 1, 2]);
    expect(result.confusion[1]).toEqual([0, 0, 1]);
    expect(result.perClass).toHaveLength(3);
    expect(result.samples).toBe(3);
  });
});
