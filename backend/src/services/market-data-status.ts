import type { Market } from '../../../src/lib/types';
import { config } from '../config';
import { evaluateMarketSession, marketSessionCalendarFor } from '../trader/sessions';

export type MarketDataStatus = 'LIVE' | 'DELAYED' | 'END_OF_DAY' | 'HISTORICAL' | 'MARKET CLOSED' | 'OFFLINE';
export type MarketDataMode = 'live-stream' | 'rest' | 'end-of-day' | 'historical';

// Keep market closure separate from provider freshness; without a configured calendar, report polling state.
export function deriveMarketDataStatus(input: {
  market: Market;
  stale: boolean;
  liveTickAt: number | null;
  fetchedAt: number;
  hasCandles: boolean;
}, now = Date.now(), calendars: typeof config.marketSessionCalendar = config.marketSessionCalendar): { status: MarketDataStatus; mode: MarketDataMode; lastUpdateAt: number | null } {
  const calendar = marketSessionCalendarFor(input.market, calendars);
  const marketClosed = Boolean(calendar && !evaluateMarketSession(input.market, now, calendars).allowed);
  const status = marketClosed ? 'MARKET CLOSED'
    : input.stale || !input.hasCandles ? 'OFFLINE'
      : input.liveTickAt ? 'LIVE' : 'DELAYED';
  const mode: MarketDataMode = input.liveTickAt ? 'live-stream' : 'rest';
  return { status, mode, lastUpdateAt: input.liveTickAt ?? (input.hasCandles ? input.fetchedAt : null) };
}
