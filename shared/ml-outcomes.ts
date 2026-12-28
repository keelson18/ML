export type MlOutcomeClass = 'BUY' | 'SELL' | 'NO_TRADE';
export interface MlOutcomeProbabilities {
  buy: number;
  sell: number;
  no_trade: number;
}

export type OutcomeOriginLookup =
  | { status: 'found'; index: number }
  | { status: 'outside_window' }
  | { status: 'missing_within_window' };

/**
 * Locate the exact prediction candle in a sorted candle-time window.
 * A prediction outside a rolling fetch window is not proof of missing data.
 */
export function locateOutcomeOrigin(candleTimes: readonly number[], dataEnd: number): OutcomeOriginLookup {
  if (!Number.isSafeInteger(dataEnd) || dataEnd <= 0 || candleTimes.length === 0) {
    return { status: 'outside_window' };
  }
  if (dataEnd < candleTimes[0]! || dataEnd > candleTimes[candleTimes.length - 1]!) {
    return { status: 'outside_window' };
  }
  let low = 0;
  let high = candleTimes.length - 1;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const time = candleTimes[middle]!;
    if (time === dataEnd) return { status: 'found', index: middle };
    if (time < dataEnd) low = middle + 1;
    else high = middle - 1;
  }
  return { status: 'missing_within_window' };
}

/** Apply the same neutral-band convention used by the three-class training labels. */
export function classifyMlOutcome(returnPct: number, neutralThresholdPct: number): MlOutcomeClass {
  if (!Number.isFinite(returnPct) || !Number.isFinite(neutralThresholdPct) || neutralThresholdPct < 0) {
    throw new Error('Outcome return and threshold must be finite; threshold cannot be negative.');
  }
  if (returnPct > neutralThresholdPct) return 'BUY';
  if (returnPct < -neutralThresholdPct) return 'SELL';
  return 'NO_TRADE';
}

/** Three-class multiclass Brier score; lower is better, range is [0, 2]. */
export function multiclassBrierScore(
  probabilities: MlOutcomeProbabilities,
  actualClass: MlOutcomeClass,
): number {
  const values = [probabilities.buy, probabilities.sell, probabilities.no_trade];
  if (values.some((value) => !Number.isFinite(value) || value < 0 || value > 1)
    || Math.abs(values.reduce((sum, value) => sum + value, 0) - 1) > 0.01) {
    throw new Error('Outcome probabilities must be finite, between zero and one, and sum to one.');
  }
  const actual = {
    BUY: [1, 0, 0],
    SELL: [0, 1, 0],
    NO_TRADE: [0, 0, 1],
  }[actualClass];
  return values.reduce((score, value, index) => score + (value - actual[index]!) ** 2, 0);
}

export type MlPredictionErrorCategory =
  | 'correct_prediction'
  | 'bullish_direction_error'
  | 'bearish_direction_error'
  | 'false_bullish_signal'
  | 'false_bearish_signal'
  | 'missed_bullish_move'
  | 'missed_bearish_move';

export function classifyMlPredictionError(
  predictedClass: MlOutcomeClass,
  actualClass: MlOutcomeClass,
): MlPredictionErrorCategory {
  if (predictedClass === actualClass) return 'correct_prediction';
  if (predictedClass === 'BUY' && actualClass === 'SELL') return 'bullish_direction_error';
  if (predictedClass === 'SELL' && actualClass === 'BUY') return 'bearish_direction_error';
  if (predictedClass === 'BUY' && actualClass === 'NO_TRADE') return 'false_bullish_signal';
  if (predictedClass === 'SELL' && actualClass === 'NO_TRADE') return 'false_bearish_signal';
  if (predictedClass === 'NO_TRADE' && actualClass === 'BUY') return 'missed_bullish_move';
  return 'missed_bearish_move';
}
