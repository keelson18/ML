import { describe, expect, it } from 'vitest';
import { parseAutonomousTradingEnabled, parseLiveFeedEnabled } from './config';

describe('AUTONOMOUS_TRADING configuration', () => {
  it('defaults to disabled and accepts only explicit boolean strings', () => {
    expect(parseAutonomousTradingEnabled(undefined)).toBe(false);
    expect(parseAutonomousTradingEnabled('false')).toBe(false);
    expect(parseAutonomousTradingEnabled('true')).toBe(true);
  });

  it('fails startup validation for ambiguous values', () => {
    expect(() => parseAutonomousTradingEnabled('yes')).toThrow('AUTONOMOUS_TRADING must be either true or false.');
  });
});

// Live feeds require an explicit, strictly parsed server environment opt-in.
describe('parseLiveFeedEnabled', () => {
  it('defaults to disabled and accepts only boolean strings', () => {
    expect(parseLiveFeedEnabled(undefined)).toBe(false);
    expect(parseLiveFeedEnabled('false')).toBe(false);
    expect(parseLiveFeedEnabled('true')).toBe(true);
    expect(() => parseLiveFeedEnabled('yes')).toThrow('LIVE_FEED_ENABLED must be either true or false.');
  });
});
