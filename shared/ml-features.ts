export interface MlCandle { time: number; open: number; high: number; low: number; close: number; volume: number }

/** Ordered, versioned OHLCV plus market-regime feature contract. */
export const ML_FEATURE_NAMES = [
  'return1', 'return3', 'return5', 'return10', 'return20', 'rsi14', 'macd', 'macdSignal',
  'sma20Distance', 'sma50Distance', 'sma200Distance', 'bollingerWidth', 'volumeChange', 'atr14Pct',
  'regimeTrendDirection', 'regimeTrendStrength', 'regimeVolatilityRatio', 'regimeRangePosition',
] as const;

export type MlFeatureName = typeof ML_FEATURE_NAMES[number];

export type MlClassId = 0 | 1 | 2; // SELL, NO_TRADE, BUY

/** Versioned three-class labels. Unlike the legacy binary labels, neutral rows are retained. */
export function labelThreeClass(forwardReturn: number, thresholdReturn: number): MlClassId {
  if (!Number.isFinite(forwardReturn) || !Number.isFinite(thresholdReturn) || thresholdReturn < 0) {
    throw new Error('Forward return must be finite and threshold must be finite and non-negative.');
  }
  return forwardReturn < -thresholdReturn ? 0 : forwardReturn > thresholdReturn ? 2 : 1;
}

export function computeThreeClassLabels(
  candles: MlCandle[],
  sampleIndices: number[],
  horizon: number,
  minimumMoveAtr: number,
): { labels: MlClassId[]; forwardReturns: number[] } {
  validateCandles(candles);
  if (!Number.isInteger(horizon) || horizon < 1 || !Number.isFinite(minimumMoveAtr) || minimumMoveAtr < 0) {
    throw new Error('A positive horizon and non-negative finite ATR threshold are required.');
  }
  const atr = new Array<number>(candles.length).fill(0);
  for (let index = 1; index < candles.length; index += 1) {
    const candle = candles[index]!;
    const previousClose = candles[index - 1]!.close;
    const trueRange = Math.max(
      candle.high - candle.low,
      Math.abs(candle.high - previousClose),
      Math.abs(candle.low - previousClose),
    );
    // Match computeMlFeatures exactly: seed with observed true range, then use
    // Wilder's recursive smoothing from bar 14 onward.
    atr[index] = index < 14 ? trueRange : (atr[index - 1]! * 13 + trueRange) / 14;
  }

  const labels: MlClassId[] = [];
  const forwardReturns: number[] = [];
  for (const index of sampleIndices) {
    if (!Number.isInteger(index) || index < 0 || index + horizon >= candles.length) throw new Error('Each class label requires a valid forward window.');
    const candle = candles[index]!;
    const future = candles[index + horizon]!;
    const forwardReturn = (future.close - candle.close) / candle.close;
    labels.push(labelThreeClass(forwardReturn, minimumMoveAtr * atr[index]! / candle.close));
    forwardReturns.push(forwardReturn);
  }
  return { labels, forwardReturns };
}

function validateCloses(closes: number[], period: number): void {
  if (!Number.isInteger(period) || period < 1) throw new Error('RSI period must be a positive integer.');
  if (closes.some((close) => !Number.isFinite(close) || close <= 0)) {
    throw new Error('RSI closes must be finite positive prices.');
  }
}

function validateCandles(candles: MlCandle[]): void {
  for (let index = 0; index < candles.length; index += 1) {
    const candle = candles[index];
    if (!candle || ![candle.time, candle.open, candle.high, candle.low, candle.close, candle.volume].every(Number.isFinite)) {
      throw new Error(`ML candle ${index} contains a missing or non-finite value.`);
    }
    if (candle.open <= 0 || candle.high <= 0 || candle.low <= 0 || candle.close <= 0 || candle.volume < 0) {
      throw new Error(`ML candle ${index} contains an invalid price or volume.`);
    }
    if (candle.high < Math.max(candle.open, candle.close) || candle.low > Math.min(candle.open, candle.close) || candle.low > candle.high) {
      throw new Error(`ML candle ${index} has inconsistent OHLC values.`);
    }
    if (index > 0 && candle.time <= candles[index - 1]!.time) {
      throw new Error('ML candle times must be strictly increasing.');
    }
  }
}

export function computeRsi(closes: number[], period = 14): number[] {
  validateCloses(closes, period);
  const out = new Array<number>(closes.length).fill(50);
  if (closes.length <= period) return out;

  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i += 1) {
    const change = closes[i]! - closes[i - 1]!;
    if (change > 0) gain += change;
    else loss -= change;
  }

  let averageGain = gain / period;
  let averageLoss = loss / period;
  out[period] = averageGain === 0 && averageLoss === 0
    ? 50
    : averageLoss === 0 ? 100 : 100 - 100 / (1 + averageGain / averageLoss);

  for (let i = period + 1; i < closes.length; i += 1) {
    const change = closes[i]! - closes[i - 1]!;
    averageGain = (averageGain * (period - 1) + Math.max(0, change)) / period;
    averageLoss = (averageLoss * (period - 1) + Math.max(0, -change)) / period;
    out[i] = averageGain === 0 && averageLoss === 0
      ? 50
      : averageLoss === 0 ? 100 : 100 - 100 / (1 + averageGain / averageLoss);
  }
  return out;
}

export function computeMlFeatures(
  candles: MlCandle[],
  options: { predictionHorizon?: number; minimumMoveAtr?: number; includeUnlabeledTail?: boolean } = {},
): { features: number[][]; labels: Array<number | null>; sampleIndices: number[]; forwardReturns: number[]; valid: boolean } {
  const predictionHorizon = options.predictionHorizon ?? 5;
  const minimumMoveAtr = options.minimumMoveAtr ?? 0.1;
  const includeUnlabeledTail = options.includeUnlabeledTail ?? false;
  validateCandles(candles);
  if (!Number.isInteger(predictionHorizon) || predictionHorizon < 1) throw new Error('Prediction horizon must be a positive integer.');
  if (!Number.isFinite(minimumMoveAtr) || minimumMoveAtr < 0) throw new Error('Minimum ATR move must be finite and non-negative.');
  if (candles.length < 210) return { features: [], labels: [], sampleIndices: [], forwardReturns: [], valid: false };

  const closes = candles.map((candle) => candle.close);
  const highs = candles.map((candle) => candle.high);
  const lows = candles.map((candle) => candle.low);
  const volumes = candles.map((candle) => candle.volume);
  const ema = (values: number[], period: number) => {
    const multiplier = 2 / (period + 1);
    let previous = values[0]!;
    return values.map((_, index) => (index === 0 ? previous : (previous = values[index]! * multiplier + previous * (1 - multiplier))));
  };
  const sma = (values: number[], period: number) => values.map((_, index) =>
    index < period - 1 ? Number.NaN : values.slice(index - period + 1, index + 1).reduce((sum, value) => sum + value, 0) / period);

  const rsi = computeRsi(closes);
  const ma20 = sma(closes, 20);
  const ma50 = sma(closes, 50);
  const ma200 = sma(closes, 200);
  const ema12 = ema(closes, 12);
  const ema26 = ema(closes, 26);
  const macdLine = ema12.map((value, index) => value - ema26[index]!);
  const macdSignal = ema(macdLine, 9);
  const bbWidth = ma20.map((middle, index) => {
    if (Number.isNaN(middle)) return 0;
    let sumSquared = 0;
    for (let cursor = index - 19; cursor <= index; cursor += 1) sumSquared += (closes[cursor]! - middle) ** 2;
    return (4 * Math.sqrt(sumSquared / 20)) / middle;
  });
  const volumeChange = volumes.map((volume, index) => index === 0 ? 0 : volume / (volumes[index - 1]! || 1) - 1);
  const trueRanges = new Array<number>(closes.length).fill(0);
  const atr = new Array<number>(closes.length).fill(0);
  for (let i = 1; i < closes.length; i += 1) {
    const trueRange = Math.max(highs[i]! - lows[i]!, Math.abs(highs[i]! - closes[i - 1]!), Math.abs(lows[i]! - closes[i - 1]!));
    trueRanges[i] = trueRange;
    atr[i] = i < 14 ? trueRange : (atr[i - 1]! * 13 + trueRange) / 14;
  }
  // A rolling 50-bar true-range mean provides a slow volatility reference.
  // Every value uses the current and preceding bars only.
  const meanTrueRange50 = trueRanges.map((_, index) => {
    if (index < 49) return Number.NaN;
    return trueRanges.slice(index - 49, index + 1).reduce((sum, value) => sum + value, 0) / 50;
  });

  const features: number[][] = [];
  const labels: Array<number | null> = [];
  const sampleIndices: number[] = [];
  const forwardReturns: number[] = [];
  const featureEnd = includeUnlabeledTail ? closes.length : closes.length - predictionHorizon;
  for (let i = 200; i < featureEnd; i += 1) {
    const price = closes[i]!;
    const threshold = minimumMoveAtr * atr[i]!;
    const hasForwardWindow = i + predictionHorizon < closes.length;
    const future = hasForwardWindow ? closes[i + predictionHorizon]! : undefined;
    const forwardReturn = future === undefined ? undefined : (future - price) / price;
    const label = forwardReturn === undefined ? undefined
      : labelThreeClass(forwardReturn, threshold / price);
    const ret = (period: number) => price / closes[i - period]! - 1;
    features.push([
      ret(1), ret(3), ret(5), ret(10), ret(20), rsi[i]! / 100,
      macdLine[i]! / price, macdSignal[i]! / price,
      ma20[i]! / price - 1, ma50[i]! / price - 1, ma200[i]! / price - 1,
      bbWidth[i]!, volumeChange[i]!, atr[i]! / price,
      Math.sign(ma20[i]! - ma50[i]!),
      Math.abs(ma20[i]! - ma50[i]!) / (atr[i]! || price * 1e-8),
      atr[i]! / (meanTrueRange50[i]! || atr[i]! || price * 1e-8),
      (() => {
        const windowHigh = Math.max(...highs.slice(i - 19, i + 1));
        const windowLow = Math.min(...lows.slice(i - 19, i + 1));
        return (price - windowLow) / (windowHigh - windowLow || price * 1e-8);
      })(),
    ]);
    labels.push(label ?? null);
    sampleIndices.push(i);
    forwardReturns.push(future === undefined ? Number.NaN : (future - price) / price);
  }
  return { features, labels, sampleIndices, forwardReturns, valid: labels.filter((label) => label !== null).length > 50 };
}
