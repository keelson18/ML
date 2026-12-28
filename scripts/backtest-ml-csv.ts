/**
 * Offline, reproducible ML walk-forward backtest from a local 1-minute MID-price CSV.
 * No network calls, database writes, live orders, or model promotion occur.
 *
 * Example:
 * pnpm ml:backtest:csv -- --symbol=BTCUSD --timeframe=1h --timezone=UTC \
 *   --start=2025-01-01T00:00:00Z --end=2026-01-01T00:00:00Z \
 *   --file=./data/BTCUSD.csv --side=mid --fee-per-side=0.0005 \
 *   --spread-round-trip=0.001 --slippage-per-side=0.0005
 */
import { createReadStream } from 'node:fs';
import { CsvHistoricalDataSource, type CsvSideFile } from '../backend/src/trader/historical-data-source';
import { computeMlFeatures, labelThreeClass } from '../shared/ml-features';
import { applyTemperatureScaling, fitTemperatureScaling, predictSoftmax, predictionMetrics, probabilityMetrics, trainSoftmax } from '../shared/ml-multiclass';
import { compareMulticlassWithBaseline, majorityClassPrediction, purgedChronologicalSplit } from '../shared/ml-baseline';
import { runHistoricalBacktest } from '../shared/ml-backtest';
import type { Timeframe } from '../src/lib/types';

function parseArgs(values: string[]): Record<string, string> {
  const result: Record<string, string> = {};
  for (const value of values) {
    const match = /^--([a-z-]+)=(.+)$/.exec(value);
    if (!match || result[match[1]!]) throw new Error('Use unique --name=value options.');
    result[match[1]!] = match[2]!;
  }
  const allowed = new Set(['symbol','timeframe','timezone','start','end','file','side','fee-per-side','spread-round-trip','slippage-per-side','minimum-move-atr','epochs']);
  if (Object.keys(result).some((key) => !allowed.has(key))) throw new Error('Unknown backtest option.');
  return result;
}
function rate(args: Record<string, string>, name: string): number {
  const value = Number(args[name]);
  if (args[name] === undefined || !Number.isFinite(value) || value < 0 || value >= 1) {
    throw new Error('--' + name + ' is required and must be a fraction in [0, 1).');
  }
  return value;
}
function regime(features: number[]): string {
  const trend = features[15]! >= 0.5 ? (features[14]! > 0 ? 'trend-up' : 'trend-down') : 'range';
  return trend + (features[16]! >= 1.5 ? '-high-volatility' : '-normal-volatility');
}
function argmax(values: readonly number[]): 0 | 1 | 2 {
  let best: 0 | 1 | 2 = 0;
  for (let index = 1; index < 3; index += 1) if (values[index]! > values[best]!) best = index as 0 | 1 | 2;
  return best;
}
function pick<T>(values: T[], indices: number[]): T[] { return indices.map((index) => values[index]!); }

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const symbol = args.symbol?.toUpperCase();
  const timeframe = args.timeframe as Timeframe;
  if (!symbol || !['1m','5m','1d'].includes(timeframe)
    || !args.timezone || !args.start || !args.end || !args.file || args.side !== 'mid') {
    throw new Error('Specify --symbol, --timeframe=1m|5m|1d (the base-feature model contract), --timezone, --start, --end, --file and --side=mid.');
  }
  const startMs = Date.parse(args.start);
  const endMs = Date.parse(args.end);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs >= endMs) throw new Error('Start and end must be valid increasing ISO dates.');
  const costs = {
    feeRatePerSide: rate(args, 'fee-per-side'),
    spreadRateRoundTrip: rate(args, 'spread-round-trip'),
    slippageRatePerSide: rate(args, 'slippage-per-side'),
  };
  const minimumMoveAtr = args['minimum-move-atr'] === undefined ? 0.1 : Number(args['minimum-move-atr']);
  const epochs = args.epochs === undefined ? 200 : Number(args.epochs);
  if (!Number.isFinite(minimumMoveAtr) || minimumMoveAtr < 0 || !Number.isInteger(epochs) || epochs < 1 || epochs > 2000) {
    throw new Error('Minimum ATR move must be non-negative and epochs must be an integer from 1 to 2000.');
  }

  const file: CsvSideFile = { open: () => createReadStream(args.file!) };
  const source = new CsvHistoricalDataSource({ symbol, timeframe: '1m', timezone: args.timezone, single: file, singleSide: 'mid' });
  const dataset = await source.load({ symbol, timeframe, startMs, endMs });
  if (dataset.priceSide !== 'mid') throw new Error('Backtest requires an explicitly declared MID-price CSV.');
  const built = computeMlFeatures(dataset.candles, { predictionHorizon: 5, minimumMoveAtr });
  if (!built.valid || built.features.length !== built.labels.length) throw new Error('Not enough valid history to build the versioned ML feature set.');
  const rows = built.sampleIndices.map((_, index) => index).filter((index) => built.labels[index] !== null);
  const split = purgedChronologicalSplit(pick(built.sampleIndices, rows), dataset.candles.length, 5);
  const trainRows = split.train.map((index) => rows[index]!);
  const validationRows = split.validation.map((index) => rows[index]!);
  const testRows = split.test.map((index) => rows[index]!);
  if (!trainRows.length || !validationRows.length || !testRows.length) throw new Error('Chronological split produced an empty train, validation or test partition.');
  const trainLabels = pick(built.labels as number[], trainRows);
  const model = trainSoftmax(
    pick(built.features, trainRows), trainLabels, epochs, 0.1, 'ohlcv-regime-18-v2',
    pick(built.features, trainRows).map(regime),
  );
  const validationProbabilities = pick(built.features, validationRows).map((row) => predictSoftmax(model, row));
  const validationLabels = pick(built.labels as number[], validationRows);
  const calibration = fitTemperatureScaling(validationProbabilities, validationLabels);
  const testProbabilities = pick(built.features, testRows).map((row) => {
    const raw = predictSoftmax(model, row);
    return applyTemperatureScaling(raw, calibration.temperature);
  });
  const testLabels = pick(built.labels as number[], testRows);
  const predictions = testProbabilities.map(argmax);
  const majorityClass = majorityClassPrediction(trainLabels);
  const majorityPredictions = Array<number>(testRows.length).fill(majorityClass);
  const momentumPredictions = testRows.map((row) => {
    const candleIndex = built.sampleIndices[row]!;
    const candle = dataset.candles[candleIndex]!;
    const previous = dataset.candles[candleIndex - 1]!;
    const threshold = minimumMoveAtr * built.features[row]![13]!;
    return labelThreeClass((candle.close - previous.close) / previous.close, threshold);
  });
  const testIndices = pick(built.sampleIndices, testRows);
  const testReturns = pick(built.forwardReturns, testRows);
  const testRegimes = pick(built.features, testRows).map(regime);
  const classification = predictionMetrics(predictions, testLabels);
  const probabilities = probabilityMetrics(testProbabilities, testLabels);
  const majorityComparison = compareMulticlassWithBaseline(predictions, majorityPredictions, testLabels);
  const momentumComparison = compareMulticlassWithBaseline(predictions, momentumPredictions, testLabels);
  const mlBacktest = runHistoricalBacktest({ predictions, forwardReturns: testReturns, regimes: testRegimes, sampleIndices: testIndices, horizonBars: 5, costs });
  const majorityBacktest = runHistoricalBacktest({ predictions: majorityPredictions, forwardReturns: testReturns, regimes: testRegimes, sampleIndices: testIndices, horizonBars: 5, costs });
  const momentumBacktest = runHistoricalBacktest({ predictions: momentumPredictions, forwardReturns: testReturns, regimes: testRegimes, sampleIndices: testIndices, horizonBars: 5, costs });

  console.log(JSON.stringify({
    status: 'offline-historical-backtest-complete',
    warning: 'Research result only. Not a live-trading recommendation, model approval, or guarantee of future performance.',
    instrument: { symbol, timeframe, provider: dataset.provider, priceSide: dataset.priceSide, spreadMode: dataset.spreadMode },
    dataset: { id: dataset.datasetId, sha256: dataset.dataHash, bars: dataset.coverage.bars, start: dataset.coverage.start, end: dataset.coverage.end, quality: dataset.quality },
    methodology: { horizonBars: 5, featureSchema: 'ohlcv-regime-18-v2', split: '70/15/15 purged chronological', trainSamples: trainRows.length, validationSamples: validationRows.length, testSamples: testRows.length, epochs, minimumMoveAtr, calibration: { calibrated: calibration.calibrated, method: calibration.method, samples: calibration.samples, temperature: calibration.temperature } },
    executionCosts: { ...costs, roundTripRate: costs.feeRatePerSide * 2 + costs.spreadRateRoundTrip + costs.slippageRatePerSide * 2 },
    ml: { classification, probability: probabilities, majorityComparison, momentumComparison, backtest: mlBacktest },
    baselines: { majorityClass, majorityBacktest, momentumBacktest },
    promotionEligible: false,
    generatedAt: new Date().toISOString(),
  }, null, 2));
}
main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Historical ML backtest failed.');
  process.exitCode = 1;
});
