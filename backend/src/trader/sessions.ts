// Applies per-exchange calendars; crypto remains available 24/7 by default.
import type { Candle, Market, Timeframe } from '../../../src/lib/types';
import { config } from '../config';
import { candleSeconds } from './candle-math';
import type { WeeklyClosure } from './default-market-calendars';

export interface SessionEvaluation {
  allowed: boolean;
  scoreMultiplier: number;
  reason: string;
}

function minuteOfDay(value: string): number {
  const [hour, minute] = value.split(':').map(Number);
  return hour * 60 + minute;
}

// Resolve symbol overrides before exchange and asset-class defaults.
export function marketSessionCalendarFor(market: Market, calendars: typeof config.marketSessionCalendar = config.marketSessionCalendar) {
  return calendars[market.symbol] ?? calendars[market.exchange] ?? calendars[market.marketType];
}

function weeklyClosureApplies(weekday: number, minute: number, closures: WeeklyClosure[]): boolean {
  const position = weekday * 1_440 + minute;
  return closures.some((closure) => {
    const start = closure.startWeekday * 1_440 + minuteOfDay(closure.start);
    const end = closure.endWeekday * 1_440 + minuteOfDay(closure.end);
    const span = (end - start + 10_080) % 10_080;
    if (span === 0) return false;
    return (position - start + 10_080) % 10_080 < span;
  });
}

export function evaluateMarketSession(
  market: Market,
  timestamp = Date.now(),
  calendars: typeof config.marketSessionCalendar = config.marketSessionCalendar,
): SessionEvaluation {
  if (market.marketType === 'crypto') return { allowed: true, scoreMultiplier: 1, reason: 'Crypto session filter is off; markets trade 24/7.' };

  const calendar = marketSessionCalendarFor(market, calendars);
  if (!calendar) return { allowed: false, scoreMultiplier: 0, reason: 'No market-hours calendar is configured; entries are blocked for this market.' };
  const date = new Date(timestamp);
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: calendar.timezone,
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const parts = Object.fromEntries(formatter.formatToParts(date).map((part) => [part.type, part.value]));
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday ?? '');
  const localDate = `${parts.year}-${parts.month}-${parts.day}`;
  if (calendar.holidays.includes(localDate)) return { allowed: false, scoreMultiplier: 0, reason: `Market is closed for the configured holiday ${localDate}.` };
  if (!calendar.weekdays.includes(weekday)) return { allowed: false, scoreMultiplier: 0, reason: 'Market is closed on this calendar day.' };

  const now = Number(parts.hour) * 60 + Number(parts.minute);
  if (weeklyClosureApplies(weekday, now, calendar.closedWeekly ?? [])) {
    return { allowed: false, scoreMultiplier: 0, reason: 'Market is closed during the configured weekly break.' };
  }
  const open = minuteOfDay(calendar.open);
  const close = minuteOfDay(calendar.close);
  const inSession = close > open ? now >= open && now < close : now >= open || now < close;
  if (!inSession) return { allowed: false, scoreMultiplier: 0, reason: 'Outside the configured market session.' };
  const minutesAfterOpen = (now - open + 1_440) % 1_440;
  const minutesBeforeClose = (close - now + 1_440) % 1_440;
  if (minutesAfterOpen < calendar.openAuctionBlackoutMinutes) return { allowed: false, scoreMultiplier: 0, reason: 'Opening auction blackout is active.' };
  if (calendar.closeAuctionBlackoutMinutes > 0 && minutesBeforeClose <= calendar.closeAuctionBlackoutMinutes) return { allowed: false, scoreMultiplier: 0, reason: 'Closing auction blackout is active.' };
  return { allowed: true, scoreMultiplier: calendar.scoreMultiplier, reason: 'Inside the configured market session.' };
}

// Filter provider bars by timestamp and log every removal with its session reason, never by flatness.
export function filterClosedSessionCandles(market: Market, timeframe: Timeframe, candles: Candle[]): Candle[] {
  if (market.marketType === 'crypto') return candles;
  const retained: Candle[] = [];
  const removedByReason = new Map<string, number>();
  for (const candle of candles) {
    const session = evaluateMarketSession(market, candle.time * 1000);
    if (session.allowed) retained.push(candle);
    else {
      const reason = session.reason.includes('holiday') ? 'configured-holiday'
        : session.reason.includes('weekly break') ? 'weekly-break'
          : session.reason.includes('calendar day') ? 'closed-weekday' : 'outside-session';
      removedByReason.set(reason, (removedByReason.get(reason) ?? 0) + 1);
    }
  }
  const removedCount = candles.length - retained.length;
  if (removedCount > 0) console.info({ symbol: market.symbol, timeframe, removedCount, removedByReason: Object.fromEntries(removedByReason) }, 'provider candles removed by configured market sessions');
  return retained;
}

export interface ExpectedSessionGap { from: number; to: number }

// Return only gaps whose omitted candle opens all fall inside scheduled closures.
export function expectedSessionGaps(
  market: Market,
  timeframe: Timeframe,
  candles: Candle[],
  previousStoredTime?: number | null,
): ExpectedSessionGap[] {
  const ordered = [...candles].sort((left, right) => left.time - right.time);
  const step = candleSeconds(timeframe, ordered[0]?.time ?? previousStoredTime ?? 0);
  const pairs: ExpectedSessionGap[] = [];
  const checkPair = (from: number, to: number) => {
    if (to - from <= step || (to - from) % step !== 0) return;
    let sawClosedBar = false;
    for (let time = from + step; time < to; time += step) {
      if (evaluateMarketSession(market, time * 1000).allowed) return;
      sawClosedBar = true;
    }
    if (sawClosedBar) pairs.push({ from, to });
  };
  if (previousStoredTime !== undefined && previousStoredTime !== null && ordered[0]) checkPair(previousStoredTime, ordered[0].time);
  for (let index = 1; index < ordered.length; index += 1) checkPair(ordered[index - 1]!.time, ordered[index]!.time);
  return pairs;
}
