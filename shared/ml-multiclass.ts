export const PREDICTION_SCHEMA_VERSION = 'prediction-v2' as const;
export const FEATURE_SCHEMA_V4 = 'market-mtf-regime-v4' as const;
export const PREDICTION_CLASSES = ['SELL', 'NO_TRADE', 'BUY'] as const;
export type PredictionClass = typeof PREDICTION_CLASSES[number];
export type ClassId = 0 | 1 | 2;

export interface MulticlassModel {
  schemaVersion: typeof PREDICTION_SCHEMA_VERSION;
  featureSchemaVersion: typeof FEATURE_SCHEMA_V4;
  classMapping: typeof PREDICTION_CLASSES;
  weights: number[][];
  bias: number[];
  mean: number[];
  std: number[];
  classCounts: [number, number, number];
}

export function softmax(logits: number[]): [number, number, number] {
  if (logits.length !== 3 || logits.some((value) => !Number.isFinite(value))) throw new Error('Three finite logits are required.');
  const max = Math.max(...logits);
  const exps = logits.map((value) => Math.exp(value - max));
  const sum = exps.reduce((total, value) => total + value, 0);
  return [exps[0]! / sum, exps[1]! / sum, exps[2]! / sum];
}

export function trainSoftmax(features: number[][], labels: number[], epochs = 300, learningRate = 0.05): MulticlassModel {
  if (!features.length || features.length !== labels.length || !Number.isInteger(epochs) || epochs < 1 || !(learningRate > 0)) throw new Error('Valid training rows, labels, epochs and learning rate are required.');
  const dimensions = features[0]!.length;
  if (!dimensions || features.some((row) => row.length !== dimensions || row.some((value) => !Number.isFinite(value)))) throw new Error('Training features must be finite and consistently sized.');
  const classCounts: [number, number, number] = [0, 0, 0];
  labels.forEach((label) => {
    if (!Number.isInteger(label) || label < 0 || label > 2) throw new Error('Class labels must be SELL=0, NO_TRADE=1 or BUY=2.');
    classCounts[label as ClassId] += 1;
  });
  if (classCounts.some((count) => count === 0)) throw new Error('All three classes need training examples.');
  const mean = Array.from({ length: dimensions }, (_, j) => features.reduce((sum, row) => sum + row[j]!, 0) / features.length);
  const std = mean.map((m, j) => Math.sqrt(features.reduce((sum, row) => sum + (row[j]! - m) ** 2, 0) / features.length) || 1);
  const weights = Array.from({ length: 3 }, () => new Array<number>(dimensions).fill(0));
  const bias = [0, 0, 0];
  // Inverse-frequency weights are derived exclusively from this training partition.
  const sampleWeights = labels.map((label) => features.length / (3 * classCounts[label as ClassId]!));
  for (let epoch = 0; epoch < epochs; epoch += 1) {
    const gradients = weights.map(() => new Array<number>(dimensions).fill(0));
    const biasGradients = [0, 0, 0];
    features.forEach((row, i) => {
      const x = row.map((value, j) => (value - mean[j]!) / std[j]!);
      const probabilities = softmax(weights.map((w, c) => bias[c]! + x.reduce((sum, value, j) => sum + value * w[j]!, 0)));
      for (let c = 0; c < 3; c += 1) {
        const error = (probabilities[c]! - (labels[i] === c ? 1 : 0)) * sampleWeights[i]!;
        biasGradients[c]! += error;
        for (let j = 0; j < dimensions; j += 1) gradients[c]![j]! += error * x[j]!;
      }
    });
    for (let c = 0; c < 3; c += 1) {
      bias[c]! -= learningRate * biasGradients[c]! / features.length;
      for (let j = 0; j < dimensions; j += 1) weights[c]![j]! -= learningRate * gradients[c]![j]! / features.length;
    }
  }
  return { schemaVersion: PREDICTION_SCHEMA_VERSION, featureSchemaVersion: FEATURE_SCHEMA_V4, classMapping: PREDICTION_CLASSES, weights, bias, mean, std, classCounts };
}

export function predictSoftmax(model: MulticlassModel, features: number[]): [number, number, number] {
  if (model.schemaVersion !== PREDICTION_SCHEMA_VERSION || model.featureSchemaVersion !== FEATURE_SCHEMA_V4
    || JSON.stringify(model.classMapping) !== JSON.stringify(PREDICTION_CLASSES)) throw new Error('Unsupported prediction artifact schema.');
  if (features.length !== model.mean.length || features.some((value) => !Number.isFinite(value))) throw new Error('Inference feature schema mismatch.');
  return softmax(model.weights.map((weights, c) => model.bias[c]! + features.reduce((sum, value, j) => sum + ((value - model.mean[j]!) / model.std[j]!) * weights[j]!, 0)));
}

export function predictionMetrics(predictions: number[], labels: number[]) {
  if (!labels.length || predictions.length !== labels.length) throw new Error('Matching non-empty predictions and labels are required.');
  const confusion = Array.from({ length: 3 }, () => [0, 0, 0]);
  predictions.forEach((prediction, i) => {
    if (!Number.isInteger(prediction) || prediction < 0 || prediction > 2 || !Number.isInteger(labels[i]) || labels[i]! < 0 || labels[i]! > 2) throw new Error('Metrics require three-class IDs.');
    confusion[labels[i]!]![prediction]! += 1;
  });
  const perClass = confusion.map((row, c) => {
    const support = row.reduce((sum, value) => sum + value, 0);
    const predicted = confusion.reduce((sum, actual) => sum + actual[c]!, 0);
    const precision = row[c]! / (predicted || 1);
    const recall = row[c]! / (support || 1);
    return { precision, recall, f1: 2 * precision * recall / (precision + recall || 1), support };
  });
  return { confusion, perClass, accuracy: confusion.reduce((sum, row, i) => sum + row[i]!, 0) / labels.length,
    macroF1: perClass.reduce((sum, metric) => sum + metric.f1, 0) / 3,
    balancedAccuracy: perClass.reduce((sum, metric) => sum + metric.recall, 0) / 3, samples: labels.length };
}
