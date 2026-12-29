import { describe, expect, it } from 'vitest';
import { classifyMlOutcome, classifyMlPredictionError, locateOutcomeOrigin, multiclassBrierScore } from './ml-outcomes';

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

  it('does not treat observations outside a rolling candle window as missing data', () => {
    expect(locateOutcomeOrigin([200, 300, 400], 100)).toEqual({ status: 'outside_window' });
    expect(locateOutcomeOrigin([200, 300, 400], 500)).toEqual({ status: 'outside_window' });
  });

  it('marks a missing candle only when its timestamp falls inside the fetched window', () => {
    expect(locateOutcomeOrigin([200, 300, 400], 350)).toEqual({ status: 'missing_within_window' });
  });

  it('returns the exact candle index for a prediction origin', () => {
    expect(locateOutcomeOrigin([200, 300, 400], 300)).toEqual({ status: 'found', index: 1 });
  });

  it('rejects malformed probabilities and thresholds', () => {
    expect(() => multiclassBrierScore({ buy: 0.7, sell: 0.7, no_trade: 0 }, 'BUY')).toThrow();
    expect(() => classifyMlOutcome(0, -0.1)).toThrow();
  });
});
