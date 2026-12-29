import { computeMlFeatures, computeRsi, ML_FEATURE_NAMES, type MlCandle } from './ml-features.ts';

export const MTF_FEATURE_SCHEMA_V1 = 'ohlcv-regime-mtf-compact-v2' as const;
const TIMEFRAME_SECONDS: Record<string, number> = {
  '15m': 900, '30m': 1_800, '1h': 3_600, '4h': 14_400, '1d': 86_400,
};
const MTF_TIMEFRAMES: Record<string, readonly string[]> = {
  '15m': ['1h', '4h'],
  '30m': ['1h', '4h'],
  '1h': ['4h', '1d'],
  '4h': ['1d'],
};
const COMPACT_FEATURE_NAMES = [
  'return1', 'return5', 'return20', 'rsi14', 'sma20Distance',
  'bollingerWidth20', 'volumeChange', 'atr14Pct', 'regimeTrendDirection',
  'regimeTrendStrength', 'regimeVolatilityRatio', 'regimeRangePosition',
] as const;

export function mtfFeatureNames(timeframe: string): string[] {
  const required = requiredMtfTimeframes(timeframe);
  return [
    ...ML_FEATURE_NAMES,
    ...required.flatMap((higher) => COMPACT_FEATURE_NAMES.map((name) => `${higher}.${name}`)),
  ];
}

export function requiredMtfTimeframes(timeframe: string): string[] {
  return [...(MTF_TIMEFRAMES[timeframe] ?? [])];
}

function validateTimeframe(timeframe: string): number {
  const seconds = TIMEFRAME_SECONDS[timeframe];
  if (!seconds) throw new Error(`MTF features do not support timeframe ${timeframe}.`);
  return seconds;
}

function compactHigherFeatures(candles: readonly MlCandle[]): Map<number, number[]> {
  if (candles.length < 21) return new Map();
  for (let index = 0; index < candles.length; index += 1) {
    const candle = candles[index]!;
    if (![candle.time, candle.open, candle.high, candle.low, candle.close, candle.volume].every(Number.isFinite)
      || !Number.isSafeInteger(candle.time) || candle.open <= 0 || candle.high <= 0 || candle.low <= 0
      || candle.close <= 0 || candle.volume < 0
      || candle.high < Math.max(candle.open, candle.close, candle.low)
      || candle.low > Math.min(candle.open, candle.close, candle.high)
      || (index > 0 && candle.time <= candles[index - 1]!.time)) {
      throw new Error(`Invalid higher-timeframe candle at index ${index}.`);
    }
  }
  const closes = candles.map((candle) => candle.close);
  const rsi = computeRsi(closes, 14);
  const atr = new Array<number>(candles.length).fill(0);
  for (let i = 1; i < candles.length; i += 1) {
    const candle = candles[i]!;
    const previousClose = closes[i - 1]!;
    const range = Math.max(candle.high - candle.low, Math.abs(candle.high - previousClose), Math.abs(candle.low - previousClose));
    atr[i] = i < 14 ? range : (atr[i - 1]! * 13 + range) / 14;
  }
  const trueRanges = candles.map((candle, index) => index === 0 ? 0 : Math.max(
    candle.high - candle.low,
    Math.abs(candle.high - closes[index - 1]!),
    Math.abs(candle.low - closes[index - 1]!),
  ));
  const meanTrueRange50 = trueRanges.map((_, index) => index < 49 ? Number.NaN
    : trueRanges.slice(index - 49, index + 1).reduce((sum, value) => sum + value, 0) / 50);
  const result = new Map<number, number[]>();
  for (let i = 50; i < candles.length; i += 1) {
    const price = closes[i]!;
    const window = closes.slice(i - 19, i + 1);
    const mean = window.reduce((sum, value) => sum + value, 0) / 20;
    const trendMean50 = closes.slice(i - 49, i + 1).reduce((sum, value) => sum + value, 0) / 50;
    const variance = window.reduce((sum, value) => sum + (value - mean) ** 2, 0) / 20;
    const previousVolume = candles[i - 1]!.volume;
    result.set(i, [
      price / closes[i - 1]! - 1,
      price / closes[i - 5]! - 1,
      price / closes[i - 20]! - 1,
      rsi[i]! / 100,
      price / mean - 1,
      (4 * Math.sqrt(variance)) / mean,
      candles[i]!.volume / (previousVolume || 1) - 1,
      atr[i]! / price,
      Math.sign(mean - trendMean50),
      Math.abs(mean - trendMean50) / (atr[i]! || price * 1e-8),
      atr[i]! / (meanTrueRange50[i]! || atr[i]! || price * 1e-8),
      (price - Math.min(...candles.slice(i - 19, i + 1).map((item) => item.low))) /
        (Math.max(...candles.slice(i - 19, i + 1).map((item) => item.high)) - Math.min(...candles.slice(i - 19, i + 1).map((item) => item.low)) || price * 1e-8),
    ]);
  }
  return result;
}

export interface MtfFeatureSet {
  features: number[][];
  labels: Array<number | null>;
  sampleIndices: number[];
  forwardReturns: number[];
  featureNames: string[];
  valid: boolean;
}

/**
 * Aligns completed higher-timeframe feature rows to each base candle close.
 * A higher-timeframe candle is eligible only when its close time is <= the
 * base candle close time. No nearest-future candle or forming candle is used.
 */
export function computeMtfFeatures(
  baseCandles: MlCandle[],
  timeframe: string,
  higherCandles: Readonly<Record<string, readonly MlCandle[] | undefined>>,
  options: { predictionHorizon?: number; minimumMoveAtr?: number; includeUnlabeledTail?: boolean } = {},
): MtfFeatureSet {
  const baseSeconds = validateTimeframe(timeframe);
  const required = requiredMtfTimeframes(timeframe);
  if (!required.length) throw new Error(`No higher-timeframe feature contract is defined for ${timeframe}.`);
  for (const higher of required) {
    validateTimeframe(higher);
    const series = higherCandles[higher];
    if (!series || series.length < 51) throw new Error(`At least 51 closed ${higher} candles are required for regime-aware MTF features.`);
  }

  const base = computeMlFeatures(baseCandles, options);
  const higherRows = new Map<string, { candles: readonly MlCandle[]; rows: Map<number, number[]>; seconds: number }>();
  for (const higher of required) {
    const candles = higherCandles[higher]!;
    higherRows.set(higher, { candles, rows: compactHigherFeatures(candles), seconds: validateTimeframe(higher) });
  }

  const featureNames = mtfFeatureNames(timeframe);
  const features: number[][] = [];
  const labels: Array<number | null> = [];
  const sampleIndices: number[] = [];
  const forwardReturns: number[] = [];

  for (let row = 0; row < base.sampleIndices.length; row += 1) {
    const baseIndex = base.sampleIndices[row]!;
    const baseCloseTime = baseCandles[baseIndex]!.time + baseSeconds;
    const combined = [...base.features[row]!];
    let aligned = true;

    for (const higher of required) {
      const source = higherRows.get(higher)!;
      let selected: number[] | undefined;
      // Search backward so only a higher candle that has fully closed by this
      // base candle's close can contribute to the feature vector.
      for (let index = source.candles.length - 1; index >= 50; index -= 1) {
        if (source.candles[index]!.time + source.seconds <= baseCloseTime) {
          selected = source.rows.get(index);
          break;
        }
      }
      if (!selected) { aligned = false; break; }
      combined.push(...selected);
    }

    if (!aligned || combined.length !== featureNames.length || combined.some((value) => !Number.isFinite(value))) continue;
    features.push(combined);
    labels.push(base.labels[row] ?? null);
    sampleIndices.push(baseIndex);
    forwardReturns.push(base.forwardReturns[row]!);
  }

  return {
    features, labels, sampleIndices, forwardReturns, featureNames,
    valid: features.length > 50 && labels.some((label) => label !== null),
  };
}
