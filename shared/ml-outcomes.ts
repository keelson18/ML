export type MlOutcomeClass = 'BUY' | 'SELL' | 'NO_TRADE';
export interface MlOutcomeProbabilities {
  buy: number;
  sell: number;
  no_trade: number;
}

/** Apply the same neutral-band convention used by the three-class training labels. */
export function classifyMlOutcome(returnPct: number, neutralThresholdPct: number): MlOutcomeClass {
  if (!Number.isFinite(returnPct) || !Number.isFinite(neutralThresholdPct) || neutralThresholdPct < 0) {
    throw new Error('Outcome return and neutral threshold must be finite; threshold cannot be negative.');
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
