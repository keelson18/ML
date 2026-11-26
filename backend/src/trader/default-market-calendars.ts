// Ship provider-reviewed session defaults; callers can override any symbol, exchange, or market-type key.
export interface WeeklyClosure {
  startWeekday: number;
  start: string;
  endWeekday: number;
  end: string;
}

export interface MarketSessionCalendar {
  timezone: string;
  open: string;
  close: string;
  weekdays: number[];
  holidays: string[];
  closedWeekly?: WeeklyClosure[];
  openAuctionBlackoutMinutes: number;
  closeAuctionBlackoutMinutes: number;
  scoreMultiplier: number;
}

const WEEKDAYS = [1, 2, 3, 4, 5];
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
function dateKey(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function weekdayOf(year: number, month: number, day: number): number {
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

function nthWeekday(year: number, month: number, weekday: number, occurrence: number): number {
  const first = weekdayOf(year, month, 1);
  return 1 + ((weekday - first + 7) % 7) + (occurrence - 1) * 7;
}

function lastWeekday(year: number, month: number, weekday: number): number {
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return lastDay - ((weekdayOf(year, month, lastDay) - weekday + 7) % 7);
}

// Meeus/Jones/Butcher Gregorian Easter calculation used for exchange holiday dates.
function easterSunday(year: number): { month: number; day: number } {
  const a = year % 19; const b = Math.floor(year / 100); const c = year % 100;
  const d = Math.floor(b / 4); const e = b % 4; const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3); const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4); const k = c % 4; const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451); const value = h + l - 7 * m + 114;
  return { month: Math.floor(value / 31), day: (value % 31) + 1 };
}

function observedFixedDate(year: number, month: number, day: number): string {
  const weekday = weekdayOf(year, month, day);
  const date = new Date(Date.UTC(year, month - 1, day + (weekday === 6 ? -1 : weekday === 0 ? 1 : 0)));
  return dateKey(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

function usExchangeHolidays(firstYear = 1990, lastYear = 2200): string[] {
  const dates = new Set<string>();
  for (let year = firstYear; year <= lastYear; year += 1) {
    const easter = easterSunday(year);
    const goodFriday = new Date(Date.UTC(year, easter.month - 1, easter.day - 2));
    dates.add(dateKey(year, goodFriday.getUTCMonth() + 1, goodFriday.getUTCDate()));
    dates.add(observedFixedDate(year, 1, 1));
    dates.add(dateKey(year, 1, nthWeekday(year, 1, 1, 3)));
    dates.add(dateKey(year, 2, nthWeekday(year, 2, 1, 3)));
    dates.add(dateKey(year, 5, lastWeekday(year, 5, 1)));
    if (year >= 2022) dates.add(observedFixedDate(year, 6, 19));
    dates.add(observedFixedDate(year, 7, 4));
    dates.add(dateKey(year, 9, nthWeekday(year, 9, 1, 1)));
    dates.add(dateKey(year, 11, nthWeekday(year, 11, 4, 4)));
    dates.add(observedFixedDate(year, 12, 25));
  }
  return [...dates].sort();
}

function europeanExchangeHolidays(year: number): string[] {
  const easter = easterSunday(year);
  const easterDate = new Date(Date.UTC(year, easter.month - 1, easter.day));
  const goodFriday = new Date(easterDate); goodFriday.setUTCDate(goodFriday.getUTCDate() - 2);
  const easterMonday = new Date(easterDate); easterMonday.setUTCDate(easterMonday.getUTCDate() + 1);
  return [
    dateKey(year, 1, 1),
    dateKey(year, goodFriday.getUTCMonth() + 1, goodFriday.getUTCDate()),
    dateKey(year, easterMonday.getUTCMonth() + 1, easterMonday.getUTCDate()),
    dateKey(year, 5, 1), dateKey(year, 12, 25), dateKey(year, 12, 26),
  ];
}

function londonExchangeHolidays(year: number): string[] {
  const easter = easterSunday(year);
  const easterDate = new Date(Date.UTC(year, easter.month - 1, easter.day));
  const goodFriday = new Date(easterDate); goodFriday.setUTCDate(goodFriday.getUTCDate() - 2);
  const easterMonday = new Date(easterDate); easterMonday.setUTCDate(easterMonday.getUTCDate() + 1);
  return [
    observedFixedDate(year, 1, 1),
    dateKey(year, goodFriday.getUTCMonth() + 1, goodFriday.getUTCDate()),
    dateKey(year, easterMonday.getUTCMonth() + 1, easterMonday.getUTCDate()),
    dateKey(year, 5, nthWeekday(year, 5, 1, 1)),
    dateKey(year, 5, lastWeekday(year, 5, 1)),
    dateKey(year, 8, lastWeekday(year, 8, 1)),
    observedFixedDate(year, 12, 25), observedFixedDate(year, 12, 26),
  ];
}

function calendar(timezone: string, open: string, close: string, weekdays: number[], holidays: string[], closedWeekly: WeeklyClosure[] = []): MarketSessionCalendar {
  return { timezone, open, close, weekdays, holidays, closedWeekly, openAuctionBlackoutMinutes: 0, closeAuctionBlackoutMinutes: 0, scoreMultiplier: 1 };
}

// These are exchange/provider display sessions, not a claim about a broker's CFD contract hours.
export function createDefaultMarketSessionCalendars(firstYear = 1990, lastYear = 2200): Record<string, MarketSessionCalendar> {
  const usHolidays = usExchangeHolidays(firstYear, lastYear);
  const eurHolidays = Array.from({ length: lastYear - firstYear + 1 }, (_, index) => europeanExchangeHolidays(firstYear + index)).flat().sort();
  const ukHolidays = Array.from({ length: lastYear - firstYear + 1 }, (_, index) => londonExchangeHolidays(firstYear + index)).flat().sort();
  const usCash = calendar('America/New_York', '09:30', '16:00', WEEKDAYS, usHolidays);
  const usIndex = calendar('America/New_York', '09:30', '16:00', WEEKDAYS, usHolidays);
  const forex = calendar('America/New_York', '00:00', '23:59', ALL_DAYS, [], [
    { startWeekday: 5, start: '17:00', endWeekday: 0, end: '17:00' },
  ]);
  // Twelve Data's public XAU/XAG/WTI instrument pages report 24/7 hours; no closure is inferred from flat bars.
  const providerContinuous = calendar('UTC', '00:00', '00:00', ALL_DAYS, []);
  return {
    forex,
    commodity: providerContinuous,
    stock: usCash,
    NASDAQ: usCash,
    NYSE: usCash,
    index: usIndex,
    SPX500: usIndex,
    NAS100: usIndex,
    US30: usIndex,
    UK100: calendar('Europe/London', '08:00', '16:30', WEEKDAYS, ukHolidays),
    GER40: calendar('Europe/Berlin', '09:00', '17:30', WEEKDAYS, eurHolidays),
    FRA40: calendar('Europe/Paris', '09:00', '17:30', WEEKDAYS, eurHolidays),
  };
}
