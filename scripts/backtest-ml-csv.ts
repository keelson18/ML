/**
 * Offline, reproducible ML walk-forward backtest from a local 1-minute MID or paired BID/ASK CSV.
 * No network calls, database writes, live orders, or model promotion occur.
 *
 * Example:
 * pnpm ml:backtest:csv -- --symbol=BTCUSD --timeframe=5m --timezone=UTC \
 *   --start=2025-01-01T00:00:00Z --end=2026-01-01T00:00:00Z \
 *   --file=./data/BTCUSD.csv --side=mid --fee-per-side=0.0005 \
 *   --spread-round-trip=0.001 --slippage-per-side=0.0005
 */
import { createReadStream } from 'node:fs';
import { CsvHistoricalDataSource, type CsvSideFile } from '../backend/src/trader/historical-data-source';
import { computeMlFeatures, labelThreeClass, ML_FEATURE_NAMES } from '../shared/ml-features';
import { computeMtfFeatures, requiredMtfTimeframes, MTF_FEATURE_SCHEMA_V1 } from '../shared/ml-mtf-features';
import { fingerprintFeatureDataset } from '../shared/ml-feature-dataset';
import { applyTemperatureScaling, fitTemperatureScaling, predictSoftmax, predictionMetrics, probabilityMetrics, trainSoftmax } from '../shared/ml-multiclass';
import { compareMulticlassWithBaseline, majorityClassPrediction, rollingPurgedWalkForwardSplits } from '../shared/ml-baseline';
import { runHistoricalBacktest } from '../shared/ml-backtest';
import type { Timeframe } from '../src/lib/types';
import { pathToFileURL } from 'node:url';

function parseArgs(values: string[]): Record<string, string> {
  const result: Record<string, string> = {};
  for (const value of values) {
    const match = /^--([a-z-]+)=(.+)$/.exec(value);
    if (!match || result[match[1]!]) throw new Error('Use unique --name=value options.');
    result[match[1]!] = match[2]!;
  }
  const allowed = new Set(['symbol','timeframe','timezone','start','end','file','bid-file','ask-file','side','fee-per-side','spread-round-trip','slippage-per-side','minimum-move-atr','epochs']);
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
  // Match the production trainer's regime grouping: direction plus volatility,
  // with no additional strength threshold that would change sample weighting.
  const direction = features[14]!;
  const trend = direction > 0 ? 'bullish' : direction < 0 ? 'bearish' : 'ranging';
  const volatility = features[16]! >= 1.5 ? 'high-volatility' : 'normal-volatility';
  return `${trend}:${volatility}`;
}
function argmax(values: readonly number[]): 0 | 1 | 2 {
  let best: 0 | 1 | 2 = 0;
  for (let index = 1; index < 3; index += 1) if (values[index]! > values[best]!) best = index as 0 | 1 | 2;
  return best;
}
function pick<T>(values: T[], indices: number[]): T[] { return indices.map((index) => values[index]!); }

/**
 * Load enough pre-start candles for the longest base indicator warm-up.
 * Intraday instruments can have closed sessions, so use a six-times calendar
 * allowance in general. Four-hour bars use twelve times: a session-based stock
 * market may produce only one 4h candle per trading day. Daily bars use two
 * calendar years to cover weekends and exchange holidays.
 */
export function baseTimeframeWarmupMs(timeframe: Timeframe): number {
  const minutes: Partial<Record<Timeframe, number>> = {
    '1m': 1, '5m': 5, '15m': 15, '30m': 30, '1h': 60, '4h': 240, '1d': 1440,
  };
  const timeframeMinutes = minutes[timeframe];
  if (!timeframeMinutes) throw new Error('Unsupported base timeframe for historical backtesting.');
  const calendarAllowance = timeframe === '1d' ? 2 : timeframe === '4h' ? 12 : 6;
  return 200 * timeframeMinutes * 60_000 * calendarAllowance;
}

/**
 * Restrict walk-forward samples to the requested evaluation window while
 * retaining earlier candles solely as indicator/feature warm-up history.
 */
export function buildEvaluationWalkForwardSplits(
  sampleIndices: number[],
  evaluationStartIndex: number,
  candleCount: number,
  horizon: number,
) {
  if (!Number.isInteger(evaluationStartIndex) || evaluationStartIndex < 0
    || evaluationStartIndex >= candleCount) {
    throw new Error('Evaluation start must identify a candle inside the loaded dataset.');
  }
  const eligibleRows: number[] = [];
  const relativeIndices: number[] = [];
  sampleIndices.forEach((sampleIndex, row) => {
    if (sampleIndex >= evaluationStartIndex) {
      eligibleRows.push(row);
      relativeIndices.push(sampleIndex - evaluationStartIndex);
    }
  });
  const folds = rollingPurgedWalkForwardSplits(
    relativeIndices, candleCount - evaluationStartIndex, horizon,
  );
  return { eligibleRows, folds };
}


/**
 * Optional stream inputs let a trusted server adapter reuse the offline research
 * pipeline without exposing server filesystem paths to callers. When omitted,
 * the CLI continues to open explicitly supplied local paths.
 */
export interface HistoricalCsvBacktestFiles {
  single?: CsvSideFile;
  bid?: CsvSideFile;
  ask?: CsvSideFile;
}

export function resolveHistoricalCsvBacktestFiles(
  args: Record<string, string>,
  injected?: HistoricalCsvBacktestFiles,
) {
  const single = injected
    ? injected.single
    : args.file ? { open: () => createReadStream(args.file!) } : undefined;
  const bid = injected
    ? injected.bid
    : args['bid-file'] ? { open: () => createReadStream(args['bid-file']!) } : undefined;
  const ask = injected
    ? injected.ask
    : args['ask-file'] ? { open: () => createReadStream(args['ask-file']!) } : undefined;
  const paired = args.side === 'bid-ask' && Boolean(bid && ask && !single);
  const singleMid = args.side === 'mid' && Boolean(single && !bid && !ask);
  return { single, bid, ask, paired, singleMid };
}

export async function runHistoricalCsvBacktest(
  args: Record<string, string>,
  injectedFiles?: HistoricalCsvBacktestFiles,
) {
  const symbol = args.symbol?.toUpperCase();
  const timeframe = args.timeframe as Timeframe;
  const fileInputs = resolveHistoricalCsvBacktestFiles(args, injectedFiles);
  const { paired, singleMid } = fileInputs;
  const supportedTimeframes = ['1m','5m','1d','15m','30m','1h','4h'];
  if (!symbol || !supportedTimeframes.includes(timeframe)
    || !args.timezone || !args.start || !args.end || (!paired && !singleMid)) {
    throw new Error('Specify symbol, timeframe=1m|5m|1d|15m|30m|1h|4h, timezone, start/end and either --file with --side=mid or --bid-file/--ask-file with --side=bid-ask.');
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

  const source = new CsvHistoricalDataSource(paired
    ? { symbol, timeframe: '1m', timezone: args.timezone, bid: fileInputs.bid!, ask: fileInputs.ask! }
    : { symbol, timeframe: '1m', timezone: args.timezone, single: fileInputs.single!, singleSide: 'mid' });
  const baseWarmupStartMs = Math.max(0, startMs - baseTimeframeWarmupMs(timeframe));
  const dataset = await source.load({ symbol, timeframe, startMs: baseWarmupStartMs, endMs, allowPartialStart: true });
  const requiredHigher = requiredMtfTimeframes(timeframe);
  const higherDatasets: Record<string, Awaited<ReturnType<typeof source.load>>> = {};
  // Load additional pre-range history for higher-timeframe indicator warm-up.
  // The source is still the same 1m CSV, so every timeframe shares identical provenance.
  const higherWarmupMs = 105 * 86_400_000;
  for (const higherTimeframe of requiredHigher) {
    higherDatasets[higherTimeframe] = await source.load({
      symbol, timeframe: higherTimeframe as Timeframe,
      startMs: Math.max(0, startMs - higherWarmupMs), endMs, allowPartialStart: true, allowPartialEnd: true,
    });
  }
  const higherCandles = Object.fromEntries(Object.entries(higherDatasets).map(([higherTimeframe, higher]) => [higherTimeframe, higher.candles]));
  const featureSchema = requiredHigher.length ? MTF_FEATURE_SCHEMA_V1 : 'ohlcv-regime-18-v2';
  const featureDatasetId = await fingerprintFeatureDataset(
    symbol, timeframe, dataset.candles, requiredHigher.map((higherTimeframe) => ({
      timeframe: higherTimeframe, candles: higherDatasets[higherTimeframe]!.candles,
    })), featureSchema,
  );
  if (dataset.priceSide !== 'mid' && dataset.priceSide !== 'bid-ask') throw new Error('Backtest requires explicitly declared MID or paired BID/ASK prices.');
  if (paired && (!dataset.bidCandles || !dataset.askCandles)) throw new Error('Paired BID/ASK source did not return both executable quote series.');
  const executionCosts = paired ? { ...costs, spreadRateRoundTrip: 0 } : costs;
  const built = requiredHigher.length
    ? computeMtfFeatures(dataset.candles, timeframe, higherCandles, { predictionHorizon: 5, minimumMoveAtr })
    : computeMlFeatures(dataset.candles, { predictionHorizon: 5, minimumMoveAtr });
  const featureNames = requiredHigher.length
    ? (built as ReturnType<typeof computeMtfFeatures>).featureNames
    : [...ML_FEATURE_NAMES];
  if (!built.valid || built.features.length !== built.labels.length) throw new Error('Not enough valid history to build the versioned ML feature set.');
  const evaluationStartIndex = dataset.candles.findIndex((candle) => candle.time * 1000 >= startMs);
  if (evaluationStartIndex < 0) throw new Error('The CSV contains no candles inside the requested evaluation window.');
  const rows = built.sampleIndices.map((_, index) => index)
    .filter((index) => built.labels[index] !== null && built.sampleIndices[index]! >= evaluationStartIndex);
  const labels = built.labels.map((label) => {
    if (label === null) throw new Error('An unlabeled row appeared before the historical test tail.');
    return label;
  });
  const evaluationSplits = buildEvaluationWalkForwardSplits(
    pick(built.sampleIndices, rows), evaluationStartIndex, dataset.candles.length, 5,
  );
  const folds = evaluationSplits.folds;
  const outOfSample = {
    indices: [] as number[],
    predictions: [] as number[],
    labels: [] as number[],
    probabilities: [] as Array<[number, number, number]>,
    forwardReturns: [] as number[],
    buyForwardReturns: [] as number[],
    sellForwardReturns: [] as number[],
    regimes: [] as string[],
    majorityPredictions: [] as number[],
    momentumPredictions: [] as number[],
  };
  const foldReports: Array<Record<string, unknown>> = [];

  for (const fold of folds) {
    const trainRows = fold.train.map((index) => rows[evaluationSplits.eligibleRows[index]!]!);
    const validationRows = fold.validation.map((index) => rows[evaluationSplits.eligibleRows[index]!]!);
    const testRows = fold.test.map((index) => rows[evaluationSplits.eligibleRows[index]!]!);
    const trainLabels = pick(labels, trainRows);
    const model = trainSoftmax(
      pick(built.features, trainRows), trainLabels, epochs, 0.1, featureSchema,
      pick(built.features, trainRows).map(regime),
    );
    const validationProbabilities = pick(built.features, validationRows).map((row) => predictSoftmax(model, row));
    const validationLabels = pick(labels, validationRows);
    const calibration = fitTemperatureScaling(validationProbabilities, validationLabels);
    const testProbabilities = pick(built.features, testRows).map((row) => {
      const raw = predictSoftmax(model, row);
      return applyTemperatureScaling(raw, calibration.temperature);
    });
    const testLabels = pick(labels, testRows);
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
    // A signal is available only after its candle closes. Simulate entry at the
    // next candle open and exit at the close of the five-candle horizon candle.
    const testReturns = testIndices.map((sampleIndex) => {
      const entry = dataset.candles[sampleIndex + 1];
      const exit = dataset.candles[sampleIndex + 5];
      if (!entry || !exit || entry.open <= 0) throw new Error('A test signal has no complete next-open execution window.');
      return (exit.close - entry.open) / entry.open;
    });
    const buyReturns = testIndices.map((sampleIndex) => {
      const entry = paired ? dataset.askCandles![sampleIndex + 1] : dataset.candles[sampleIndex + 1];
      const exit = paired ? dataset.bidCandles![sampleIndex + 5] : dataset.candles[sampleIndex + 5];
      if (!entry || !exit || entry.open <= 0) throw new Error('A BUY signal has no complete executable quote window.');
      return (exit.close - entry.open) / entry.open;
    });
    const sellReturns = testIndices.map((sampleIndex) => {
      const entry = paired ? dataset.bidCandles![sampleIndex + 1] : dataset.candles[sampleIndex + 1];
      const exit = paired ? dataset.askCandles![sampleIndex + 5] : dataset.candles[sampleIndex + 5];
      if (!entry || !exit || entry.open <= 0) throw new Error('A SELL signal has no complete executable quote window.');
      return (entry.open - exit.close) / entry.open;
    });
    const testRegimes = pick(built.features, testRows).map(regime);
    const classification = predictionMetrics(predictions, testLabels);
    const probability = probabilityMetrics(testProbabilities, testLabels);
    const mlBacktest = runHistoricalBacktest({ predictions, forwardReturns: testReturns, regimes: testRegimes, sampleIndices: testIndices, horizonBars: 5, costs: executionCosts, ...(paired ? { directionalForwardReturns: { buy: buyReturns, sell: sellReturns } } : {}) });
    const majorityBacktest = runHistoricalBacktest({ predictions: majorityPredictions, forwardReturns: testReturns, regimes: testRegimes, sampleIndices: testIndices, horizonBars: 5, costs: executionCosts, ...(paired ? { directionalForwardReturns: { buy: buyReturns, sell: sellReturns } } : {}) });
    const momentumBacktest = runHistoricalBacktest({ predictions: momentumPredictions, forwardReturns: testReturns, regimes: testRegimes, sampleIndices: testIndices, horizonBars: 5, costs: executionCosts, ...(paired ? { directionalForwardReturns: { buy: buyReturns, sell: sellReturns } } : {}) });

    outOfSample.indices.push(...testIndices);
    outOfSample.predictions.push(...predictions);
    outOfSample.labels.push(...testLabels);
    outOfSample.probabilities.push(...testProbabilities);
    outOfSample.forwardReturns.push(...testReturns);
    outOfSample.buyForwardReturns.push(...buyReturns);
    outOfSample.sellForwardReturns.push(...sellReturns);
    outOfSample.regimes.push(...testRegimes);
    outOfSample.majorityPredictions.push(...majorityPredictions);
    outOfSample.momentumPredictions.push(...momentumPredictions);
    foldReports.push({
      fold: fold.fold,
      boundaries: {
        trainEndCandle: fold.trainEnd + evaluationStartIndex,
        validationEndCandle: fold.validationEnd + evaluationStartIndex,
        testEndCandle: fold.testEnd + evaluationStartIndex,
        evaluationStartCandle: evaluationStartIndex,
      },
      samples: { train: trainRows.length, validation: validationRows.length, test: testRows.length },
      calibration: { calibrated: calibration.calibrated, method: calibration.method, samples: calibration.samples, temperature: calibration.temperature },
      classification,
      probability,
      backtest: mlBacktest,
      baselines: { majorityBacktest, momentumBacktest },
    });
  }

  const classification = predictionMetrics(outOfSample.predictions, outOfSample.labels);
  const probability = probabilityMetrics(outOfSample.probabilities, outOfSample.labels);
  const majorityComparison = compareMulticlassWithBaseline(outOfSample.predictions, outOfSample.majorityPredictions, outOfSample.labels);
  const momentumComparison = compareMulticlassWithBaseline(outOfSample.predictions, outOfSample.momentumPredictions, outOfSample.labels);
  const directional = paired ? { directionalForwardReturns: { buy: outOfSample.buyForwardReturns, sell: outOfSample.sellForwardReturns } } : {};
  const mlBacktest = runHistoricalBacktest({ predictions: outOfSample.predictions, forwardReturns: outOfSample.forwardReturns, regimes: outOfSample.regimes, sampleIndices: outOfSample.indices, horizonBars: 5, costs: executionCosts, ...directional });
  const majorityBacktest = runHistoricalBacktest({ predictions: outOfSample.majorityPredictions, forwardReturns: outOfSample.forwardReturns, regimes: outOfSample.regimes, sampleIndices: outOfSample.indices, horizonBars: 5, costs: executionCosts, ...directional });
  const momentumBacktest = runHistoricalBacktest({ predictions: outOfSample.momentumPredictions, forwardReturns: outOfSample.forwardReturns, regimes: outOfSample.regimes, sampleIndices: outOfSample.indices, horizonBars: 5, costs: executionCosts, ...directional });

  return {
    status: 'offline-historical-backtest-complete',
    warning: 'Research result only. Not a live-trading recommendation, model approval, or guarantee of future performance.',
    instrument: { symbol, timeframe, provider: dataset.provider, priceSide: dataset.priceSide, spreadMode: dataset.spreadMode },
    dataset: {
      id: dataset.datasetId, featureDatasetId, sha256: dataset.dataHash, bars: dataset.coverage.bars,
      start: dataset.coverage.start, end: dataset.coverage.end, quality: dataset.quality,
      evaluationWindow: {
        requestedStart: new Date(startMs).toISOString(), requestedEnd: new Date(endMs).toISOString(),
        firstCandle: dataset.candles[evaluationStartIndex]!.time,
        warmupCandles: evaluationStartIndex,
      },
      higherTimeframes: Object.fromEntries(Object.entries(higherDatasets).map(([key, value]) => [key, { id: value.datasetId, sha256: value.dataHash, bars: value.coverage.bars, start: value.coverage.start, end: value.coverage.end }]))
    },
    methodology: {
      horizonBars: 5,
      execution: paired ? 'signal after midpoint feature candle close; BUY enters ask next open/exits bid horizon close; SELL enters bid next open/exits ask horizon close' : 'signal after candle close; enter next candle open; exit horizon candle close',
      featureSchema, featureNames, requiredHigherTimeframes: requiredHigher,
      baseWarmupCandles: evaluationStartIndex,
      split: '4-fold expanding-window purged walk-forward over the requested evaluation window only',
      folds: foldReports, outOfSampleTestSamples: outOfSample.labels.length, epochs, minimumMoveAtr,
    },
    executionCosts: { ...executionCosts, spreadTreatment: paired ? 'measured-from-paired-bid-ask; spreadRateRoundTrip forced to zero to prevent double counting' : 'explicit-assumption', roundTripRate: executionCosts.feeRatePerSide * 2 + executionCosts.spreadRateRoundTrip + executionCosts.slippageRatePerSide * 2 },
    ml: { classification, probability, majorityComparison, momentumComparison, backtest: mlBacktest },
    baselines: { majorityBacktest, momentumBacktest },
    promotionEligible: false,
    generatedAt: new Date().toISOString(),
  };
}

async function main() {
  const report = await runHistoricalCsvBacktest(parseArgs(process.argv.slice(2)));
  console.log(JSON.stringify(report, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Historical ML backtest failed.');
    process.exitCode = 1;
  });
}
