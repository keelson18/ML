export const PREDICTION_SCHEMA_VERSION = 'prediction-v2' as const;
export const FEATURE_SCHEMA_OHLCV_V1 = 'ohlcv-regime-18-v2' as const;
export const PREDICTION_CLASSES = ['SELL', 'NO_TRADE', 'BUY'] as const;
export type PredictionClass = typeof PREDICTION_CLASSES[number];
export type ClassId = 0 | 1 | 2;

export interface MulticlassModel {
  schemaVersion: typeof PREDICTION_SCHEMA_VERSION;
  featureSchemaVersion: string;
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

export function trainSoftmax(
  features: number[][],
  labels: number[],
  epochs = 300,
  learningRate = 0.05,
  featureSchemaVersion: string = FEATURE_SCHEMA_OHLCV_V1,
  sampleGroups?: string[],
): MulticlassModel {
  if (!featureSchemaVersion || featureSchemaVersion.length > 100) throw new Error('A valid feature schema version is required.');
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
  // Class and regime weights are derived exclusively from this training partition.
  // Equalizing regime mass reduces domination by the most common market condition;
  // class balancing remains active inside each regime.
  if (sampleGroups && (sampleGroups.length !== features.length || sampleGroups.some((group) => typeof group !== 'string' || !group.trim()))) {
    throw new Error('Training sample groups must be non-empty labels matching the training rows.');
  }
  const groupCounts = new Map<string, number>();
  sampleGroups?.forEach((group) => groupCounts.set(group, (groupCounts.get(group) ?? 0) + 1));
  const groupCount = groupCounts.size || 1;
  const rawSampleWeights = labels.map((label, index) => {
    const classWeight = features.length / (3 * classCounts[label as ClassId]!);
    const group = sampleGroups?.[index];
    const regimeWeight = group && groupCounts.size
      ? features.length / (groupCount * groupCounts.get(group)!)
      : 1;
    return classWeight * regimeWeight;
  });
  const meanSampleWeight = rawSampleWeights.reduce((sum, weight) => sum + weight, 0) / rawSampleWeights.length;
  const sampleWeights = rawSampleWeights.map((weight) => weight / meanSampleWeight);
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
  return { schemaVersion: PREDICTION_SCHEMA_VERSION, featureSchemaVersion, classMapping: PREDICTION_CLASSES, weights, bias, mean, std, classCounts };
}

export function predictSoftmax(model: MulticlassModel, features: number[]): [number, number, number] {
  if (model.schemaVersion !== PREDICTION_SCHEMA_VERSION || typeof model.featureSchemaVersion !== 'string' || !model.featureSchemaVersion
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

/** Three-class and probability metrics split by an externally supplied market regime. */
export function groupedPredictionMetrics(
  groups: string[],
  predictions: number[],
  probabilities: Array<[number, number, number]>,
  labels: number[],
) {
  if (!labels.length || groups.length !== labels.length || predictions.length !== labels.length || probabilities.length !== labels.length
    || groups.some((group) => typeof group !== 'string' || !group.trim())) {
    throw new Error('Regime metrics require matching non-empty groups, predictions, probabilities and labels.');
  }
  const grouped = new Map<string, number[]>();
  groups.forEach((group, index) => grouped.set(group, [...(grouped.get(group) ?? []), index]));
  return Object.fromEntries([...grouped.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([group, indices]) => {
    const regimePredictions = indices.map((index) => predictions[index]!);
    const regimeProbabilities = indices.map((index) => probabilities[index]!);
    const regimeLabels = indices.map((index) => labels[index]!);
    const classification = predictionMetrics(regimePredictions, regimeLabels);
    const probability = probabilityMetrics(regimeProbabilities, regimeLabels);
    return [group, {
      samples: classification.samples,
      accuracy: classification.accuracy,
      macroF1: classification.macroF1,
      balancedAccuracy: classification.balancedAccuracy,
      brierScore: probability.brierScore,
      logLoss: probability.logLoss,
    }];
  }));
}

/** Probability-quality metrics for SELL / NO_TRADE / BUY forecasts. Lower is better. */
export function probabilityMetrics(probabilities: Array<[number, number, number]>, labels: number[]) {
  if (!labels.length || probabilities.length !== labels.length) {
    throw new Error('Matching non-empty probability rows and labels are required.');
  }
  let brierTotal = 0;
  let logLossTotal = 0;
  probabilities.forEach((row, index) => {
    const label = labels[index]!;
    if (!Array.isArray(row) || row.length !== 3
      || row.some((value) => !Number.isFinite(value) || value < 0 || value > 1)
      || Math.abs(row.reduce((sum, value) => sum + value, 0) - 1) > 1e-6
      || !Number.isInteger(label) || label < 0 || label > 2) {
      throw new Error('Probability metrics require valid three-class probabilities and labels.');
    }
    brierTotal += row.reduce((sum, value, classIndex) =>
      sum + (value - (classIndex === label ? 1 : 0)) ** 2, 0);
    logLossTotal -= Math.log(Math.max(row[label]!, 1e-12));
  });
  return {
    brierScore: brierTotal / labels.length,
    logLoss: logLossTotal / labels.length,
    samples: labels.length,
  };
}

export interface TemperatureCalibration {
  temperature: number;
  calibrated: boolean;
  method: 'temperature-scaling-v1' | null;
  samples: number;
  nllBefore: number | null;
  nllAfter: number | null;
}

/** Fit a single positive temperature on a chronological validation partition only. */
export function fitTemperatureScaling(
  probabilities: Array<[number, number, number]>,
  labels: number[],
  minimumSamples = 100,
  minimumPerClass = 10,
): TemperatureCalibration {
  if (probabilities.length !== labels.length) throw new Error('Calibration probabilities and labels must have the same length.');
  if (!Number.isInteger(minimumSamples) || minimumSamples < 1 || !Number.isInteger(minimumPerClass) || minimumPerClass < 1) {
    throw new Error('Calibration sample thresholds must be positive integers.');
  }
  const counts = [0, 0, 0];
  probabilities.forEach((row, index) => {
    if (!Array.isArray(row) || row.length !== 3 || row.some((value) => !Number.isFinite(value) || value < 0 || value > 1)
      || Math.abs(row.reduce((sum, value) => sum + value, 0) - 1) > 1e-6
      || !Number.isInteger(labels[index]) || labels[index]! < 0 || labels[index]! > 2) {
      throw new Error('Calibration requires valid three-class probabilities and labels.');
    }
    counts[labels[index]!] += 1;
  });
  const unavailable = (samples: number): TemperatureCalibration => ({
    temperature: 1, calibrated: false, method: null, samples, nllBefore: null, nllAfter: null,
  });
  if (probabilities.length < minimumSamples || counts.some((count) => count < minimumPerClass)) return unavailable(probabilities.length);

  const logits = probabilities.map((row) => row.map((value) => Math.log(Math.max(value, 1e-12))));
  const loss = (temperature: number) => logits.reduce((sum, row, index) => {
    const scaled = softmax(row.map((value) => value / temperature));
    return sum - Math.log(Math.max(scaled[labels[index]!]!, 1e-12));
  }, 0) / logits.length;
  const nllBefore = loss(1);
  let bestTemperature = 1;
  let bestLoss = nllBefore;
  // A deterministic bounded grid avoids unstable optimizer behavior on small datasets.
  for (let step = 0; step <= 240; step += 1) {
    const temperature = Math.exp(Math.log(0.25) + (Math.log(4) - Math.log(0.25)) * step / 240);
    const candidateLoss = loss(temperature);
    if (candidateLoss < bestLoss) {
      bestLoss = candidateLoss;
      bestTemperature = temperature;
    }
  }
  const improved = nllBefore - bestLoss > 1e-4;
  return {
    temperature: improved ? bestTemperature : 1,
    calibrated: improved,
    method: improved ? 'temperature-scaling-v1' : null,
    samples: probabilities.length,
    nllBefore: Number(nllBefore.toFixed(8)),
    nllAfter: Number((improved ? bestLoss : nllBefore).toFixed(8)),
  };
}

/** Apply a fitted temperature to raw class probabilities. */
export function applyTemperatureScaling(
  probabilities: [number, number, number],
  temperature: number,
): [number, number, number] {
  if (!Number.isFinite(temperature) || temperature <= 0) throw new Error('A positive finite calibration temperature is required.');
  if (probabilities.some((value) => !Number.isFinite(value) || value < 0 || value > 1)
    || Math.abs(probabilities.reduce((sum, value) => sum + value, 0) - 1) > 1e-6) {
    throw new Error('Valid three-class probabilities are required.');
  }
  return softmax(probabilities.map((value) => Math.log(Math.max(value, 1e-12)) / temperature));
}
