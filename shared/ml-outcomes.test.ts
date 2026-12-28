import { describe, expect, it } from 'vitest';
import { classifyMlOutcome, classifyMlPredictionError, multiclassBrierScore } from './ml-outcomes';

describe('ML prediction outcome metrics', () => {
  it('classifies moves outside the neutral band', () => {
    expect(classifyMlOutcome(0.25, 0.1)).toBe('BUY');
    expect(classifyMlOutcome(-0.25, 0.1)).toBe('SELL');
  });

  it('classifies moves inside the neutral band as NO_TRADE', () => {
    expect(classifyMlOutcome(0.1, 0.1)).toBe('NO_TRADE');
    expect(classifyMlOutcome(-0.1, 0.1)).toBe('NO_TRADE');
  });

  it('returns zero Brier score for a perfect three-class prediction', () => {
    expect(multiclassBrierScore({ buy: 1, sell: 0, no_trade: 0 }, 'BUY')).toBe(0);
  });

  it('classifies prediction mistakes into actionable categories', () => {
    expect(classifyMlPredictionError('BUY', 'SELL')).toBe('bullish_direction_error');
    expect(classifyMlPredictionError('NO_TRADE', 'BUY')).toBe('missed_bullish_move');
    expect(classifyMlPredictionError('SELL', 'NO_TRADE')).toBe('false_bearish_signal');
    expect(classifyMlPredictionError('BUY', 'BUY')).toBe('correct_prediction');
  });

  it('rejects malformed probabilities and thresholds', () => {
    expect(() => multiclassBrierScore({ buy: 0.7, sell: 0.7, no_trade: 0 }, 'BUY')).toThrow();
    expect(() => classifyMlOutcome(0, -0.1)).toThrow();
  });
});
