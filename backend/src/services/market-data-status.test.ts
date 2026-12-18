import { describe, expect, it } from 'vitest';
import { deriveMarketDataStatus } from './market-data-status';
import { getMarket } from '../../../src/lib/markets';

// Verify polling, live ticks, stale data and scheduled closure remain distinct states.
describe('deriveMarketDataStatus', () => {
  const market = getMarket('BTCUSD')!;
  const base = { market, stale: false, liveTickAt: null, fetchedAt: 1_000, hasCandles: true };

  it('reports polling as delayed with its last server fetch time', () => {
    expect(deriveMarketDataStatus(base)).toEqual({ status: 'DELAYED', mode: 'rest', lastUpdateAt: 1_000 });
  });

  it('reports fresh server ticks as live and stale data as offline', () => {
    expect(deriveMarketDataStatus({ ...base, liveTickAt: 900 })).toEqual({ status: 'LIVE', mode: 'live-stream', lastUpdateAt: 900 });
    expect(deriveMarketDataStatus({ ...base, stale: true }).status).toBe('OFFLINE');
  });

  it('does not mark a scheduled market closure as feed downtime', () => {
    const forex = { ...base, market: getMarket('EURUSD')!, stale: true };
    const calendars = { forex: { timezone: 'UTC', open: '00:00', close: '23:59', weekdays: [1, 2, 3, 4, 5], holidays: [], openAuctionBlackoutMinutes: 0, closeAuctionBlackoutMinutes: 0, scoreMultiplier: 1 } };
    expect(deriveMarketDataStatus(forex, Date.parse('2026-10-10T12:00:00Z'), calendars).status).toBe('MARKET CLOSED');
    expect(deriveMarketDataStatus({ ...forex, stale: false }, Date.parse('2026-10-09T12:00:00Z'), calendars).status).toBe('DELAYED');
  });
});
