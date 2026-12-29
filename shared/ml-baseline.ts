export interface ClassificationMetrics { accuracy: number; f1: number; samples: number }
export interface PairedBaselineComparison {
  modelWins: number;
  baselineWins: number;
  discordantPairs: number;
  modelAccuracy: number;
  baselineAccuracy: number;
  modelWinsLowerBound: number;
  beatsBaseline: boolean;
}
export interface ReturnCalibrationBucket { lowerProbability: number; upperProbability: number; samples: number; expectedReturnPct: number | null }
export interface ChronologicalSampleSplit { train: number[]; validation: number[]; test: number[]; trainBoundary: number; testBoundary: number }

export interface WalkForwardSampleSplit {
  fold: number;
  train: number[];
  validation: number[];
  test: number[];
  trainEnd: number;
  validationEnd: number;
  testEnd: number;
}

/**
 * Expanding-window walk-forward partitions. Each fold's validation and test
 * labels are purged so their forward horizon cannot cross the next boundary.
 * Test windows are disjoint and advance chronologically.
 */
export function rollingPurgedWalkForwardSplits(
  sampleIndices: number[],
  candleCount: number,
  horizon: number,
  options: { folds?: number; initialTrainFraction?: number; validationFraction?: number } = {},
): WalkForwardSampleSplit[] {
  const folds = options.folds ?? 4;
  const initialTrainFraction = options.initialTrainFraction ?? 0.5;
  const validationFraction = options.validationFraction ?? 0.1;
  if (!Number.isInteger(candleCount) || candleCount < 1 || !Number.isInteger(horizon) || horizon < 1
    || !Number.isInteger(folds) || folds < 1
    || !Number.isFinite(initialTrainFraction) || initialTrainFraction <= 0 || initialTrainFraction >= 1
    || !Number.isFinite(validationFraction) || validationFraction <= 0 || validationFraction >= 1
    || initialTrainFraction + validationFraction >= 1) {
    throw new Error('Walk-forward boundaries, folds and horizon must be valid.');
  }
  if (sampleIndices.some((index, row) => !Number.isSafeInteger(index) || index < 0
    || (row > 0 && index <= sampleIndices[row - 1]!))) {
    throw new Error('Sample indices must be strictly increasing and unique.');
  }
  if (sampleIndices.some((index) => index + horizon >= candleCount)) {
    throw new Error('Sample indices must identify a valid forward-label window.');
  }
  const testWindowFraction = (1 - initialTrainFraction - validationFraction) / folds;
  const result: WalkForwardSampleSplit[] = [];
  for (let fold = 0; fold < folds; fold += 1) {
    const trainEnd = Math.floor(candleCount * (initialTrainFraction + fold * testWindowFraction));
    const validationEnd = Math.floor(trainEnd + candleCount * validationFraction);
    const testEnd = fold === folds - 1 ? candleCount
      : Math.floor(validationEnd + candleCount * testWindowFraction);
    const train: number[] = [];
    const validation: number[] = [];
    const test: number[] = [];
    sampleIndices.forEach((sampleIndex, row) => {
      if (sampleIndex < trainEnd && sampleIndex + horizon < trainEnd) train.push(row);
      else if (sampleIndex >= trainEnd && sampleIndex < validationEnd
        && sampleIndex + horizon < validationEnd) validation.push(row);
      else if (sampleIndex >= validationEnd && sampleIndex < testEnd
        && sampleIndex + horizon < testEnd) test.push(row);
    });
    if (!train.length || !validation.length || !test.length) {
      throw new Error('Walk-forward fold ' + (fold + 1) + ' has an empty train, validation or test partition.');
    }
    result.push({ fold: fold + 1, train, validation, test, trainEnd, validationEnd, testEnd });
  }
  return result;
}

export function purgedChronologicalSplit(sampleIndices: number[], candleCount: number, horizon: number): ChronologicalSampleSplit {
  if (!Number.isInteger(candleCount) || candleCount < 1 || !Number.isInteger(horizon) || horizon < 1) {
    throw new Error('Candle count and prediction horizon must be positive integers.');
  }
  if (sampleIndices.some((index, row) => row > 0 && index <= sampleIndices[row - 1]!)) {
    throw new Error('Sample indices must be strictly increasing and unique.');
  }
  const trainBoundary = Math.floor(candleCount * 0.7);
  const testBoundary = Math.floor(candleCount * 0.85);
  const train: number[] = [];
  const validation: number[] = [];
  const test: number[] = [];
  sampleIndices.forEach((index, row) => {
    if (!Number.isInteger(index) || index < 0 || index + horizon >= candleCount) throw new Error('Sample indices must identify a valid forward-label window.');
    if (index < trainBoundary && index + horizon < trainBoundary) train.push(row);
    else if (index >= trainBoundary && index < testBoundary && index + horizon < testBoundary) validation.push(row);
    else if (index >= testBoundary) test.push(row);
  });
  return { train, validation, test, trainBoundary, testBoundary };
}

export function classificationMetrics(predictions: number[], labels: number[]): ClassificationMetrics {
  if (predictions.length !== labels.length) throw new Error('Predictions and labels must have the same length.');
  if (labels.length === 0) throw new Error('Cannot evaluate an empty test set.');
  let truePositive = 0;
  let falsePositive = 0;
  let trueNegative = 0;
  let falseNegative = 0;
  for (let index = 0; index < labels.length; index += 1) {
    const predicted = predictions[index];
    const actual = labels[index];
    if ((predicted !== 0 && predicted !== 1) || (actual !== 0 && actual !== 1)) throw new Error('Classification values must be binary.');
    if (predicted === 1 && actual === 1) truePositive += 1;
    else if (predicted === 1) falsePositive += 1;
    else if (actual === 0) trueNegative += 1;
    else falseNegative += 1;
  }
  const precision = truePositive / (truePositive + falsePositive || 1);
  const recall = truePositive / (truePositive + falseNegative || 1);
  return {
    accuracy: (truePositive + trueNegative) / labels.length,
    f1: 2 * precision * recall / (precision + recall || 1),
    samples: labels.length,
  };
}

export function momentumBaselineAccuracy(lastCandleReturns: number[], labels: number[]): number {
  if (lastCandleReturns.length !== labels.length) throw new Error('Baseline returns and labels must have the same length.');
  return classificationMetrics(lastCandleReturns.map((value) => value > 0 ? 1 : 0), labels).accuracy;
}

export function compareWithBaseline(
  modelPredictions: number[],
  baselinePredictions: number[],
  labels: number[],
  minimumSamples = 100,
  minimumDiscordantPairs = 20,
): PairedBaselineComparison {
  if (modelPredictions.length !== labels.length || baselinePredictions.length !== labels.length) {
    throw new Error('Model, baseline, and label samples must have the same length.');
  }
  if (labels.length === 0) throw new Error('Cannot compare models on an empty test set.');
  if (!Number.isInteger(minimumSamples) || minimumSamples < 1
    || !Number.isInteger(minimumDiscordantPairs) || minimumDiscordantPairs < 1) {
    throw new Error('Minimum comparison sample counts must be positive integers.');
  }
  const modelMetrics = classificationMetrics(modelPredictions, labels);
  const baselineMetrics = classificationMetrics(baselinePredictions, labels);
  let modelWins = 0;
  let baselineWins = 0;
  for (let index = 0; index < labels.length; index += 1) {
    const modelCorrect = modelPredictions[index] === labels[index];
    const baselineCorrect = baselinePredictions[index] === labels[index];
    if (modelCorrect && !baselineCorrect) modelWins += 1;
    else if (baselineCorrect && !modelCorrect) baselineWins += 1;
  }
  const discordantPairs = modelWins + baselineWins;
  const winRate = discordantPairs === 0 ? 0 : modelWins / discordantPairs;
  const z = 1.6448536269514722;
  const zSquared = z * z;
  const denominator = 1 + zSquared / Math.max(1, discordantPairs);
  const center = winRate + zSquared / (2 * Math.max(1, discordantPairs));
  const radius = z * Math.sqrt(
    winRate * (1 - winRate) / Math.max(1, discordantPairs)
      + zSquared / (4 * Math.max(1, discordantPairs) ** 2),
  );
  const modelWinsLowerBound = Math.max(0, (center - radius) / denominator);
  const beatsBaseline = labels.length >= minimumSamples
    && discordantPairs >= minimumDiscordantPairs
    && modelWins > baselineWins
    && modelMetrics.accuracy > baselineMetrics.accuracy
    && modelWinsLowerBound > 0.5;
  return {
    modelWins,
    baselineWins,
    discordantPairs,
    modelAccuracy: modelMetrics.accuracy,
    baselineAccuracy: baselineMetrics.accuracy,
    modelWinsLowerBound,
    beatsBaseline,
  };
}

export function calibrateExpectedReturns(probabilities: number[], forwardReturns: number[], minimumBucketSamples = 10): ReturnCalibrationBucket[] {
  if (probabilities.length !== forwardReturns.length) throw new Error('Calibration probabilities and returns must have the same length.');
  if (!Number.isInteger(minimumBucketSamples) || minimumBucketSamples < 1) throw new Error('Minimum calibration bucket size must be a positive integer.');
  const buckets = [
    { lowerProbability: 0, upperProbability: 1 / 3 },
    { lowerProbability: 1 / 3, upperProbability: 2 / 3 },
    { lowerProbability: 2 / 3, upperProbability: 1.0000001 },
  ];
  return buckets.map(({ lowerProbability, upperProbability }) => {
    const values = probabilities.flatMap((probability, index) => {
      const value = forwardReturns[index]!;
      if (!Number.isFinite(probability) || probability < 0 || probability > 1 || !Number.isFinite(value)) throw new Error('Calibration inputs must be finite and in range.');
      return probability >= lowerProbability && probability < upperProbability ? [value] : [];
    });
    const expectedReturnPct = values.length >= minimumBucketSamples
      ? values.reduce((sum, value) => sum + value, 0) / values.length * 100
      : null;
    return { lowerProbability, upperProbability: Math.min(1, upperProbability), samples: values.length, expectedReturnPct };
  });
}

export function calibratedExpectedMove(probability: number, buckets: ReturnCalibrationBucket[]): number | null {
  if (!Number.isFinite(probability) || probability < 0 || probability > 1) throw new Error('Prediction probability must be between zero and one.');
  const bucket = buckets.find((candidate, index) => probability >= candidate.lowerProbability
    && (probability < candidate.upperProbability || (index === buckets.length - 1 && probability === 1)));
  return bucket?.expectedReturnPct ?? null;
}

export interface ExecutionCostAssumptions {
  feeRatePerSide: number;
  spreadRateRoundTrip: number;
  slippageRatePerSide: number;
}

export function evaluateDirectionalNetReturns(
  predictions: number[],
  forwardReturns: number[],
  costs: ExecutionCostAssumptions,
): { expectedNetReturnPct: number | null; samples: number; roundTripCostRate: number } {
  if (predictions.length !== forwardReturns.length) throw new Error('Predictions and forward returns must have the same length.');
  const rates = [costs.feeRatePerSide, costs.spreadRateRoundTrip, costs.slippageRatePerSide];
  if (rates.some((rate) => !Number.isFinite(rate) || rate < 0 || rate >= 1)) {
    throw new Error('Execution cost rates must be finite fractions in [0, 1).');
  }
  if (predictions.some((prediction) => !Number.isInteger(prediction) || prediction < 0 || prediction > 2)
    || forwardReturns.some((value) => !Number.isFinite(value))) {
    throw new Error('Directional return evaluation requires valid class IDs and finite forward returns.');
  }
  const roundTripCostRate = costs.feeRatePerSide * 2 + costs.spreadRateRoundTrip + costs.slippageRatePerSide * 2;
  const netReturnsPct = predictions.flatMap((prediction, index) => prediction === 1 ? []
    : [((prediction === 2 ? forwardReturns[index]! : -forwardReturns[index]!) - roundTripCostRate) * 100]);
  return {
    expectedNetReturnPct: netReturnsPct.length
      ? netReturnsPct.reduce((sum, value) => sum + value, 0) / netReturnsPct.length
      : null,
    samples: netReturnsPct.length,
    roundTripCostRate,
  };
}

/** Majority-class benchmark learned only from the training partition. */
export function majorityClassPrediction(trainingLabels: number[]): 0 | 1 | 2 {
  if (!trainingLabels.length || trainingLabels.some((label) => !Number.isInteger(label) || label < 0 || label > 2)) {
    throw new Error('Majority-class baseline requires non-empty SELL/NO_TRADE/BUY training labels.');
  }
  const counts: [number, number, number] = [0, 0, 0];
  for (const label of trainingLabels) counts[label as 0 | 1 | 2] += 1;
  // Deterministic tie-break: prefer NO_TRADE, then SELL, then BUY.
  return ([1, 0, 2] as const).reduce((best, candidate) =>
    counts[candidate] > counts[best] ? candidate : best, 1);
}

/** Three-class paired comparison for SELL / NO_TRADE / BUY model outputs. */
export function compareMulticlassWithBaseline(
  modelPredictions: number[],
  baselinePredictions: number[],
  labels: number[],
  minimumSamples = 100,
  minimumDiscordantPairs = 20,
): PairedBaselineComparison {
  if (modelPredictions.length !== labels.length || baselinePredictions.length !== labels.length) {
    throw new Error('Model, baseline, and label samples must have the same length.');
  }
  if (!labels.length) throw new Error('Cannot compare models on an empty test set.');
  if (!Number.isInteger(minimumSamples) || minimumSamples < 1
    || !Number.isInteger(minimumDiscordantPairs) || minimumDiscordantPairs < 1) {
    throw new Error('Minimum comparison sample counts must be positive integers.');
  }
  for (let index = 0; index < labels.length; index += 1) {
    if (![modelPredictions[index], baselinePredictions[index], labels[index]].every((value) => Number.isInteger(value) && value! >= 0 && value! <= 2)) {
      throw new Error('Three-class comparison values must be SELL=0, NO_TRADE=1 or BUY=2.');
    }
  }
  let modelWins = 0;
  let baselineWins = 0;
  let modelCorrect = 0;
  let baselineCorrect = 0;
  for (let index = 0; index < labels.length; index += 1) {
    const modelMatch = modelPredictions[index] === labels[index];
    const baselineMatch = baselinePredictions[index] === labels[index];
    if (modelMatch) modelCorrect += 1;
    if (baselineMatch) baselineCorrect += 1;
    if (modelMatch && !baselineMatch) modelWins += 1;
    else if (baselineMatch && !modelMatch) baselineWins += 1;
  }
  const discordantPairs = modelWins + baselineWins;
  const winRate = discordantPairs === 0 ? 0 : modelWins / discordantPairs;
  const z = 1.6448536269514722;
  const n = Math.max(1, discordantPairs);
  const zSquared = z * z;
  const denominator = 1 + zSquared / n;
  const center = winRate + zSquared / (2 * n);
  const radius = z * Math.sqrt(winRate * (1 - winRate) / n + zSquared / (4 * n * n));
  const modelWinsLowerBound = Math.max(0, (center - radius) / denominator);
  const modelAccuracy = modelCorrect / labels.length;
  const baselineAccuracy = baselineCorrect / labels.length;
  return {
    modelWins, baselineWins, discordantPairs, modelAccuracy, baselineAccuracy, modelWinsLowerBound,
    beatsBaseline: labels.length >= minimumSamples && discordantPairs >= minimumDiscordantPairs
      && modelWins > baselineWins && modelAccuracy > baselineAccuracy && modelWinsLowerBound > 0.5,
  };
}
