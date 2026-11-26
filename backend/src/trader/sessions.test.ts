// Verifies crypto stays 24/7 and configured exchange calendars block closed windows.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MARKET_UNIVERSE } from '../../../src/lib/markets';
import { evaluateMarketSession, expectedSessionGaps, filterClosedSessionCandles } from './sessions';
import { hasFreshClosedCandleData } from './market-data-quality';

const crypto = MARKET_UNIVERSE.find((market) => market.symbol === 'BTCUSD')!;
const stock = MARKET_UNIVERSE.find((market) => market.symbol === 'AAPL')!;
const forex = MARKET_UNIVERSE.find((market) => market.symbol === 'EURUSD')!;
const commodity = MARKET_UNIVERSE.find((market) => market.symbol === 'XAUUSD')!;
const calendar = {
  NASDAQ: {
    timezone: 'UTC', open: '09:00', close: '17:00', weekdays: [1, 2, 3, 4, 5], holidays: ['2026-10-05'],
    openAuctionBlackoutMinutes: 10, closeAuctionBlackoutMinutes: 10, scoreMultiplier: 0.9,
  },
};

describe('market session policy', () => {
  afterEach(() => vi.restoreAllMocks());

  it('keeps crypto open around the clock without a kill zone penalty', () => {
    const result = evaluateMarketSession(crypto, Date.parse('2026-10-04T03:00:00Z'));
    expect(result).toMatchObject({ allowed: true, scoreMultiplier: 1 });
  });

  it('uses the default stock calendar during a normal weekday session', () => {
    expect(evaluateMarketSession(stock, Date.parse('2026-10-07T15:00:00Z')).allowed).toBe(true);
  });

  it('honors configured weekday hours, auction blackouts, and holidays', () => {
    const preOpen = evaluateMarketSession(stock, Date.parse('2026-10-07T09:05:00Z'), calendar);
    const open = evaluateMarketSession(stock, Date.parse('2026-10-07T09:15:00Z'), calendar);
    const holiday = evaluateMarketSession(stock, Date.parse('2026-10-05T10:00:00Z'), calendar);
    expect(preOpen).toMatchObject({ allowed: false, reason: 'Opening auction blackout is active.' });
    expect(open).toMatchObject({ allowed: true, scoreMultiplier: 0.9 });
    expect(holiday.allowed).toBe(false);
  });

  // Forex closure boundaries are local New York wall-clock times, so DST changes move UTC boundaries.
  it('closes forex Friday at 17:00 and reopens Sunday at 17:00 New York time', () => {
    expect(evaluateMarketSession(forex, Date.parse('2026-11-20T22:00:00Z')).allowed).toBe(false);
    expect(evaluateMarketSession(forex, Date.parse('2026-11-22T21:59:00Z')).allowed).toBe(false);
    expect(evaluateMarketSession(forex, Date.parse('2026-11-22T22:00:00Z')).allowed).toBe(true);
  });

  // Both annual New York offset transitions are covered independently of UTC timestamps.
  it('handles both DST transitions for the Sunday forex reopen', () => {
    expect(evaluateMarketSession(forex, Date.parse('2026-03-08T20:59:00Z')).allowed).toBe(false);
    expect(evaluateMarketSession(forex, Date.parse('2026-03-08T21:00:00Z')).allowed).toBe(true);
    expect(evaluateMarketSession(forex, Date.parse('2026-11-01T21:59:00Z')).allowed).toBe(false);
    expect(evaluateMarketSession(forex, Date.parse('2026-11-01T22:00:00Z')).allowed).toBe(true);
  });

  // Provider bars are retained or removed by the session schedule, never by their OHLC shape.
  it('filters only forex bars inside the weekend closure and logs the removal count', () => {
    const log = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const flatBar = (time: string) => ({ time: Date.parse(time) / 1000, open: 1.1, high: 1.1, low: 1.1, close: 1.1, volume: 0 });
    const input = [
      flatBar('2026-11-20T22:00:00Z'), flatBar('2026-11-21T00:00:00Z'),
      flatBar('2026-11-22T21:00:00Z'), flatBar('2026-11-22T22:00:00Z'),
    ];
    const retained = filterClosedSessionCandles(forex, '1h', input);
    expect(retained).toEqual([input[3]]);
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ removedCount: 3, removedByReason: { 'weekly-break': 3 } }), expect.any(String));
  });

  // Weekend bars are an expected closure for continuity checks, but an open-session hole is not.
  it('recognizes expected weekend gaps without accepting ordinary missing candles', () => {
    const bar = (time: string) => ({ time: Date.parse(time) / 1000, open: 1.1, high: 1.2, low: 1, close: 1.1, volume: 1 });
    expect(expectedSessionGaps(forex, '1h', [bar('2026-11-20T21:00:00Z'), bar('2026-11-22T22:00:00Z')])).toEqual([
      { from: Date.parse('2026-11-20T21:00:00Z') / 1000, to: Date.parse('2026-11-22T22:00:00Z') / 1000 },
    ]);
    expect(expectedSessionGaps(forex, '1h', [bar('2026-11-23T15:00:00Z'), bar('2026-11-23T17:00:00Z')])).toEqual([]);
  });

  // Closed sessions do not age otherwise usable data into a freshness gap.
  it('does not mark the last valid forex candle stale during the weekend closure', () => {
    const lastFridayBar = { time: Date.parse('2026-11-20T21:00:00Z') / 1000, open: 1.1, high: 1.2, low: 1, close: 1.1, volume: 1 };
    expect(hasFreshClosedCandleData([lastFridayBar], '1h', Date.parse('2026-11-21T12:00:00Z'), 3, forex)).toBe(true);
  });

  // Exchange holidays are generated for each year and remain distinct from a data outage.
  it('closes the default US stock calendar for Thanksgiving but keeps the continuous forex market open', () => {
    const thanksgiving = Date.parse('2026-11-26T16:00:00Z');
    expect(evaluateMarketSession(stock, thanksgiving).allowed).toBe(false);
    expect(evaluateMarketSession(forex, thanksgiving).allowed).toBe(true);
  });

  // The registry's crypto instruments remain 24/7 even through the Saturday closure.
  it('keeps crypto open on Saturday', () => {
    expect(evaluateMarketSession(crypto, Date.parse('2026-11-21T12:00:00Z')).allowed).toBe(true);
  });

  // The provider's continuous commodity session includes the UTC midnight boundary.
  it('keeps commodity sessions open at midnight UTC', () => {
    expect(evaluateMarketSession(commodity, Date.parse('2026-11-21T00:00:00Z')).allowed).toBe(true);
  });
});
