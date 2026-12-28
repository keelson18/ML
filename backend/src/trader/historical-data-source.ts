// Historical prices enter the backtester through this provider-neutral contract.
import { createHash } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import type { Readable } from 'node:stream';
import type { Candle, Market, Timeframe } from '../../../src/lib/types';
import { getMarket } from '../../../src/lib/markets';
import { fetchHistoricalMarketData } from '../services/marketDataService';
import { config } from '../config';
import { evaluateMarketSession, expectedSessionGaps, filterClosedSessionCandles, marketSessionCalendarFor } from './sessions';

const MAX_CSV_BYTES = 50 * 1024 * 1024;
const MAX_CSV_ROWS = 1_000_000;
const MAX_CSV_LINE_BYTES = 16 * 1024;
const ONE_MINUTE = 60;
const timeframeMinutes: Partial<Record<Timeframe, number>> = { '5m': 5, '15m': 15, '30m': 30, '1h': 60, '4h': 240, '1d': 1440 };
type LocalDateParts = { year: number; month: number; day: number; hour: number; minute: number; second: number; millisecond: number };

export interface HistoricalDataRequest { symbol: string; timeframe: Timeframe; startMs: number; endMs: number; allowPartialStart?: boolean; allowPartialEnd?: boolean }
export interface HistoricalDataResult {
  symbol: string; provider: string; sourceInstrument: string; timeframe: Timeframe; candles: Candle[];
  bidCandles?: Candle[]; askCandles?: Candle[]; priceSide: 'bid' | 'ask' | 'mid' | 'bid-ask' | 'provider-defined'; spreadMode: 'measured' | 'assumed' | 'provider-defined';
  dataHash: string; datasetId: string; coverage: { start: number; end: number; bars: number };
  quality: { gaps: number; flatBars: number; volumeProvided: boolean }; fileHashes?: string[];
  instrumentSpec: { marketType: string; instrumentType?: string; quoteCurrency: string; pricePrecision?: number; tickSize?: number; contractSize?: number };
}

export interface HistoricalDataSource {
  readonly id: string;
  load(request: HistoricalDataRequest): Promise<HistoricalDataResult>;
}

// Current providers implement the same interface as local imports without leaking vendor response shapes.
export class ProviderHistoricalDataSource implements HistoricalDataSource {
  readonly id = 'configured-provider';
  async load(request: HistoricalDataRequest): Promise<HistoricalDataResult> {
    const series = await fetchHistoricalMarketData(request.symbol, request.timeframe, request.startMs, request.endMs);
    const candles = series.candles;
    return { symbol: request.symbol, provider: series.dataset.provider, sourceInstrument: series.dataset.sourceInstrument,
      timeframe: request.timeframe, candles, priceSide: 'provider-defined', spreadMode: 'provider-defined', dataHash: series.identity.dataVersion,
      datasetId: series.dataset.id, coverage: { start: candles[0]!.time,
        end: candles.at(-1)!.time + candleSecondsFor(request.timeframe, candles.at(-1)!), bars: candles.length },
      quality: candleQuality(candles, request.timeframe, true, getMarket(request.symbol)!), instrumentSpec: instrumentSpecification(getMarket(request.symbol)!) };
  }
}

export interface CsvSideFile { open: () => Readable }
export interface CsvHistoricalDataSourceInput {
  symbol: string; timeframe: '1m'; timezone: string; singleSide?: 'bid' | 'ask' | 'mid';
  single?: CsvSideFile; bid?: CsvSideFile; ask?: CsvSideFile;
}
interface ParsedCsv { candles: Candle[]; hash: string; volumeProvided: boolean }

// A CSV source remains process-local and in memory; it never writes imported bytes or candles to shared storage.
export class CsvHistoricalDataSource implements HistoricalDataSource {
  readonly id = 'manual-csv-local';
  private parsed?: Promise<{ market: Market; single?: ParsedCsv; bid?: ParsedCsv; ask?: ParsedCsv }>;

  constructor(private readonly input: CsvHistoricalDataSourceInput) {
    if (input.timeframe !== '1m' || !input.timezone.trim()) throw new Error('CSV import requires an explicit 1m timeframe and timezone.');
    const fileCount = Number(Boolean(input.single)) + Number(Boolean(input.bid)) + Number(Boolean(input.ask));
    if (!((fileCount === 1 && Boolean(input.single)) || (fileCount === 2 && Boolean(input.bid) && Boolean(input.ask)))) {
      throw new Error('Provide one explicitly labelled side, or both bid and ask files.');
    }
    // A one-file import must declare its quoted price side so assumed spread is not ambiguous.
    if (input.single && !input.singleSide) throw new Error('A one-sided CSV must explicitly declare bid, ask, or mid prices.');
    if (!getMarket(input.symbol)) throw new Error('CSV import symbol must match an instrument in the market registry.');
    try { new Intl.DateTimeFormat('en-US', { timeZone: input.timezone }); }
    catch { throw new Error('CSV import timezone must be a valid IANA timezone.'); }
  }

  async load(request: HistoricalDataRequest): Promise<HistoricalDataResult> {
    if (request.symbol !== this.input.symbol) throw new Error('CSV import symbol does not match the requested instrument.');
    if (request.timeframe !== '1m' && timeframeMinutes[request.timeframe] === undefined) {
      throw new Error('CSV imports support 1m source bars and complete 5m through 1d aggregates.');
    }
    if (!Number.isFinite(request.startMs) || !Number.isFinite(request.endMs) || request.startMs >= request.endMs) {
      throw new Error('CSV import date range is invalid.');
    }
    const parsed = await (this.parsed ??= this.parseInput());
    const { market } = parsed;
    const base = parsed.bid && parsed.ask ? midpointCandles(parsed.bid.candles, parsed.ask.candles) : parsed.single!.candles;
    const bid = parsed.bid?.candles;
    const ask = parsed.ask?.candles;
    const oneMinute = filterClosedSessionCandles(market, '1m', base);
    const requested = request.timeframe === '1m' ? oneMinute : aggregateCompleteCandles(oneMinute, market, request.timeframe);
    const requestedBid = bid && (request.timeframe === '1m' ? filterClosedSessionCandles(market, '1m', bid) : aggregateCompleteCandles(filterClosedSessionCandles(market, '1m', bid), market, request.timeframe));
    const requestedAsk = ask && (request.timeframe === '1m' ? filterClosedSessionCandles(market, '1m', ask) : aggregateCompleteCandles(filterClosedSessionCandles(market, '1m', ask), market, request.timeframe));
    // Never include a bar whose close falls beyond the requested end: it may
    // contain future prices relative to the backtest cutoff.
    const candles = requested.filter((candle) => candle.time * 1000 >= request.startMs
      && closeTime(request.timeframe, candle) * 1000 <= request.endMs);
    const first = candles[0]; const last = candles.at(-1);
    if (!first || !last || (!request.allowPartialStart && first.time * 1000 > request.startMs)
      || (!request.allowPartialEnd && closeTime(request.timeframe, last) * 1000 < request.endMs)) {
      throw new Error(`CSV file does not fully cover the requested dates with closed candles (${first?.time ?? 'none'}..${last ? closeTime(request.timeframe, last) : 'none'} vs ${request.startMs / 1000}..${request.endMs / 1000}); no partial range was returned.`);
    }
    if (requestedBid && requestedAsk) assertAlignedQuotes(requestedBid, requestedAsk);
    const includedTimes = new Set(candles.map((candle) => candle.time));
    const bidCandles = requestedBid?.filter((bar) => includedTimes.has(bar.time));
    const askCandles = requestedAsk?.filter((bar) => includedTimes.has(bar.time));
    const hashes = [parsed.single?.hash, parsed.bid?.hash, parsed.ask?.hash].filter((hash): hash is string => Boolean(hash));
    const dataHash = createHash('sha256').update(JSON.stringify({ hashes, symbol: request.symbol, timezone: this.input.timezone,
      timeframe: request.timeframe, start: request.startMs, end: request.endMs })).digest('hex');
    const firstCandle = candles[0]!; const lastCandle = candles.at(-1)!;
    return { symbol: request.symbol, provider: 'manual-csv-local', sourceInstrument: request.symbol, timeframe: request.timeframe,
      priceSide: requestedBid && requestedAsk ? 'bid-ask' : this.input.singleSide!,
      candles, ...(bidCandles && askCandles ? { bidCandles, askCandles } : {}),
      spreadMode: requestedBid && requestedAsk ? 'measured' : 'assumed', dataHash,
      datasetId: `csv:${request.symbol}:${request.timeframe}:${dataHash}`,
      coverage: { start: firstCandle.time, end: closeTime(request.timeframe, lastCandle), bars: candles.length },
      quality: candleQuality(candles, request.timeframe, parsed.single?.volumeProvided ?? parsed.bid!.volumeProvided, market),
      fileHashes: hashes, instrumentSpec: instrumentSpecification(market) };
  }

  private async parseInput() {
    const market = getMarket(this.input.symbol)!;
    if (this.input.single) {
      const single = await parseCsvFile(this.input.single.open(), this.input.timezone);
      validateDeclaredPriceScale(single.candles, market);
      return { market, single };
    }
    const bid = await parseCsvFile(this.input.bid!.open(), this.input.timezone);
    const ask = await parseCsvFile(this.input.ask!.open(), this.input.timezone);
    validateDeclaredPriceScale(bid.candles, market); validateDeclaredPriceScale(ask.candles, market);
    return { market, bid, ask };
  }
}

// Parse quoted rows as data only; enforce byte, row, header, timestamp, and OHLC limits while streaming.
async function parseCsvFile(stream: Readable, timezone: string): Promise<ParsedCsv> {
  const hash = createHash('sha256'); const decoder = new StringDecoder('utf8'); const candles: Candle[] = [];
  let buffer = ''; let bytes = 0; let rowNumber = 0; let dataRows = 0; let priorTime = -1;
  let columns: Record<string, number> | undefined; let columnCount = 0;
  let volumeProvided = false;
  const consume = (line: string) => {
    rowNumber += 1;
    if (Buffer.byteLength(line, 'utf8') > MAX_CSV_LINE_BYTES) throw new Error(`CSV row ${rowNumber} exceeds the row-size limit.`);
    if (!line.trim()) return;
    const cells = splitCsvLine(!columns ? line.replace(/^\uFEFF/, '') : line);
    if (!columns) { columns = resolveCsvColumns(cells); columnCount = cells.length; volumeProvided = columns.volume !== undefined; return; }
    if (++dataRows > MAX_CSV_ROWS) throw new Error('CSV file exceeds the row limit.');
    if (cells.length !== columnCount) throw new Error(`CSV row ${rowNumber} has a different column count from the header.`);
    const value = (name: string) => cells[columns![name]!]?.trim();
    const timestamp = value('timestamp');
    const time = timestamp ? parseCsvTimestamp(timestamp, timezone) : Number.NaN;
    const open = Number(value('open')); const high = Number(value('high')); const low = Number(value('low')); const close = Number(value('close'));
    const rawVolume = columns.volume === undefined ? '0' : value('volume');
    if (rawVolume === undefined || rawVolume.trim() === '') throw new Error(`CSV row ${rowNumber} has a blank volume value.`);
    const volume = Number(rawVolume);
    if (![time, open, high, low, close, volume].every(Number.isFinite) || !Number.isInteger(time) || time % ONE_MINUTE !== 0
      || open <= 0 || high <= 0 || low <= 0 || close <= 0 || volume < 0 || high < Math.max(open, close) || low > Math.min(open, close) || low > high) {
      throw new Error(`CSV row ${rowNumber} has invalid timestamp, OHLC, or volume values.`);
    }
    if (time <= priorTime) throw new Error(`CSV row ${rowNumber} is duplicate or out of chronological order.`);
    candles.push({ time, open, high, low, close, volume }); priorTime = time;
  };
  for await (const chunk of stream) {
    const bytesChunk = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += bytesChunk.byteLength;
    if (bytes > MAX_CSV_BYTES) throw new Error('CSV file exceeds the 50 MiB size limit.');
    hash.update(bytesChunk); buffer += decoder.write(bytesChunk);
    let newline = buffer.indexOf('\n');
    while (newline >= 0) { consume(buffer.slice(0, newline).replace(/\r$/, '')); buffer = buffer.slice(newline + 1); newline = buffer.indexOf('\n'); }
    if (Buffer.byteLength(buffer, 'utf8') > MAX_CSV_LINE_BYTES) throw new Error('CSV row exceeds the row-size limit.');
  }
  buffer += decoder.end();
  if (buffer) consume(buffer.replace(/\r$/, ''));
  if (!columns || candles.length === 0) throw new Error('CSV file must include a header and at least one data row.');
  return { candles, hash: hash.digest('hex'), volumeProvided };
}

// Only documented column aliases are accepted; required fields are never guessed by position.
function resolveCsvColumns(header: string[]): Record<string, number> {
  const aliases: Record<string, string[]> = { timestamp: ['timestamp', 'datetime', 'time', 'date'], open: ['open'],
    high: ['high'], low: ['low'], close: ['close'], volume: ['volume', 'vol'] };
  const normalized = header.map((cell) => cell.trim().toLowerCase().replace(/[ _-]+/g, ''));
  const columns: Record<string, number> = {};
  for (const [field, names] of Object.entries(aliases)) {
    const matches = normalized.map((name, index) => names.includes(name) ? index : -1).filter((index) => index >= 0);
    if (matches.length > 1) throw new Error(`CSV header has duplicate ${field} columns.`);
    if (matches.length === 1) columns[field] = matches[0]!;
  }
  if (['timestamp', 'open', 'high', 'low', 'close'].some((field) => columns[field] === undefined)) {
    throw new Error('CSV header must identify timestamp, open, high, low, and close columns.');
  }
  return columns;
}

// Support ordinary quoted CSV cells without executing content or accepting multiline fields.
function splitCsvLine(line: string): string[] {
  const cells: string[] = []; let cell = ''; let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]!;
    if (char === '"') {
      if (quoted && line[index + 1] === '"') { cell += '"'; index += 1; }
      else if (index === 0 || quoted || line[index - 1] === ',') quoted = !quoted;
      else throw new Error('CSV contains an invalid quote.');
    } else if (char === ',' && !quoted) { cells.push(cell); cell = ''; }
    else cell += char;
  }
  if (quoted) throw new Error('CSV multiline quoted fields are not supported.');
  cells.push(cell); return cells;
}

// Explicit-offset timestamps are absolute; local wall-clock timestamps must resolve uniquely in the confirmed zone.
function parseCsvTimestamp(value: string, timezone: string): number {
  const normalized = value.trim().replace(' ', 'T');
  const explicitZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized);
  if (explicitZone) return Math.floor(Date.parse(normalized) / 1000);
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/.exec(normalized);
  if (!match) return Number.NaN;
  const [, y, mo, d, h, mi, s = '0', ms = '0'] = match;
  const parts = { year: Number(y), month: Number(mo), day: Number(d), hour: Number(h), minute: Number(mi), second: Number(s), millisecond: Number(ms.padEnd(3, '0')) };
  const nominal = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second, parts.millisecond);
  const dateKey = `${y}-${mo}-${d}`; const cacheKey = `${timezone}:${dateKey}`;
  let offsets = zoneDayOffsets.get(cacheKey);
  if (!offsets) {
    offsets = new Set([zoneOffset(nominal - 12 * 3_600_000, timezone), zoneOffset(nominal + 12 * 3_600_000, timezone)]);
    zoneDayOffsets.set(cacheKey, offsets);
  }
  const candidates = [...offsets].map((offset) => nominal - offset).filter((candidate) => sameLocalParts(candidate, parts, timezone));
  if (candidates.length !== 1) throw new Error(`CSV timestamp has a nonexistent or ambiguous local time in ${timezone}.`);
  return Math.floor(candidates[0]! / 1000);
}

const zoneDayOffsets = new Map<string, Set<number>>();
function zonedParts(timestamp: number, timezone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(timestamp);
  const record = Object.fromEntries(parts.map(({ type, value }) => [type, Number(value)]));
  return { year: record.year!, month: record.month!, day: record.day!, hour: record.hour!, minute: record.minute!, second: record.second! };
}
function zoneOffset(timestamp: number, timezone: string): number {
  const parts = zonedParts(timestamp, timezone);
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) - Math.floor(timestamp / 1000) * 1000;
}
function sameLocalParts(timestamp: number, expected: LocalDateParts, timezone: string): boolean {
  const actual = zonedParts(timestamp, timezone);
  return actual.year === expected.year && actual.month === expected.month && actual.day === expected.day
    && actual.hour === expected.hour && actual.minute === expected.minute && actual.second === expected.second
    && timestamp % 1000 === expected.millisecond;
}

// Build higher timeframes from complete source minutes only; missing data never becomes a flat or synthetic bar.
export function aggregateCompleteCandles(oneMinute: Candle[], market: Market, timeframe: Timeframe): Candle[] {
  const width = timeframeMinutes[timeframe];
  if (!width || !oneMinute.length) throw new Error('Only 5m through 1d bars can be aggregated from 1m input.');
  const filtered = filterClosedSessionCandles(market, '1m', oneMinute);
  const groups = new Map<number, Candle[]>();
  for (const candle of filtered) {
    if (candle.time % ONE_MINUTE !== 0) throw new Error('1m source timestamps must align to UTC minute boundaries.');
    const { open, close } = bucketBounds(candle.time, market, width);
    if (candle.time < open || candle.time >= close) continue;
    const group = groups.get(open) ?? []; group.push(candle); groups.set(open, group);
  }
  const result: Candle[] = [];
  for (const [open, bars] of groups) {
    const close = bucketBounds(open, market, width).close;
    if (width !== 1440 && close - open !== width * 60) continue;
    const expected = expectedOpenMinutes(open, close, market);
    if (expected.length === 0 || bars.length !== expected.length || bars.some((bar, index) => bar.time !== expected[index])) continue;
    result.push({ time: open, closeTime: close, open: bars[0]!.open, high: Math.max(...bars.map((bar) => bar.high),),
      low: Math.min(...bars.map((bar) => bar.low)), close: bars.at(-1)!.close,
      volume: bars.reduce((sum, bar) => sum + bar.volume, 0) });
  }
  return result.sort((left, right) => left.time - right.time);
}

// Calendar opens anchor intraday bars; FX daily bars roll at 17:00 New York, and crypto uses UTC days.
function bucketBounds(timestamp: number, market: Market, widthMinutes: number): { open: number; close: number } {
  if (market.marketType === 'crypto') {
    const dayStart = Math.floor(timestamp / 86_400) * 86_400;
    const open = widthMinutes === 1440 ? dayStart : dayStart + Math.floor((timestamp - dayStart) / (widthMinutes * 60)) * widthMinutes * 60;
    return { open, close: open + widthMinutes * 60 };
  }
  const calendar = marketSessionCalendarFor(market, config.marketSessionCalendar);
  if (!calendar) throw new Error('A session calendar is required to aggregate imported candles.');
  const local = zonedParts(timestamp * 1000, calendar.timezone);
  let day = { year: local.year, month: local.month, day: local.day };
  const anchor = market.marketType === 'forex' ? '17:00' : calendar.open;
  let open = resolveLocalTimestamp(day, anchor, calendar.timezone);
  if (timestamp < open) {
    const previous = new Date(Date.UTC(day.year, day.month - 1, day.day - 1));
    day = { year: previous.getUTCFullYear(), month: previous.getUTCMonth() + 1, day: previous.getUTCDate() };
    open = resolveLocalTimestamp(day, anchor, calendar.timezone);
  }
  const nextDay = new Date(Date.UTC(day.year, day.month - 1, day.day + 1));
  const nextOpen = resolveLocalTimestamp({ year: nextDay.getUTCFullYear(), month: nextDay.getUTCMonth() + 1, day: nextDay.getUTCDate() }, anchor, calendar.timezone);
  if (widthMinutes === 1440) {
    if (market.marketType === 'forex' || calendar.open === calendar.close) return { open, close: nextOpen };
    let close = resolveLocalTimestamp(day, calendar.close, calendar.timezone);
    if (close <= open) close = resolveLocalTimestamp({ year: nextDay.getUTCFullYear(), month: nextDay.getUTCMonth() + 1, day: nextDay.getUTCDate() }, calendar.close, calendar.timezone);
    return { open, close };
  }
  const bucketOpen = open + Math.floor((timestamp - open) / (widthMinutes * 60)) * widthMinutes * 60;
  const sessionClose = market.marketType === 'forex' || calendar.open === calendar.close ? nextOpen
    : resolveLocalTimestamp(day, calendar.close, calendar.timezone);
  return { open: bucketOpen, close: Math.min(bucketOpen + widthMinutes * 60, sessionClose) };
}

function resolveLocalTimestamp(day: { year: number; month: number; day: number }, time: string, timezone: string): number {
  const [hour, minute] = time.split(':').map(Number);
  const local = `${day.year}-${String(day.month).padStart(2, '0')}-${String(day.day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00`;
  return parseCsvTimestamp(local, timezone);
}

function expectedOpenMinutes(start: number, end: number, market: Market): number[] {
  const minutes: number[] = [];
  for (let time = start; time < end; time += ONE_MINUTE) if (evaluateMarketSession(market, time * 1000).allowed) minutes.push(time);
  return minutes;
}

// Report real missing minute intervals and flat bars separately; do not remove either by price shape.
function candleQuality(candles: Candle[], timeframe: Timeframe, volumeProvided: boolean, market: Market) {
  let gaps = 0; let flatBars = 0;
  const expectedClosures = new Set(timeframe === '1d' ? []
    : expectedSessionGaps(market, timeframe, candles).map(({ from, to }) => `${from}:${to}`));
  for (let index = 0; index < candles.length; index += 1) {
    const candle = candles[index]!;
    if (candle.high === candle.low) flatBars += 1;
    if (index > 0) {
      const previous = candles[index - 1]!;
      if (timeframe === '1d' ? hasMissingDailySession(previous.time, candle.time, market)
        : candle.time - previous.time > candleSecondsFor(timeframe, previous) && !expectedClosures.has(`${previous.time}:${candle.time}`)) gaps += 1;
    }
  }
  return { gaps, flatBars, volumeProvided };
}

// Count a missing daily candle only if its calendar-aligned session actually opened between observed bars.
function hasMissingDailySession(previous: number, next: number, market: Market): boolean {
  const maxDays = Math.min(370, Math.ceil((next - previous) / 86_400) + 1);
  for (let offset = 1; offset < maxDays; offset += 1) {
    const candidate = market.marketType === 'crypto' ? previous + offset * 86_400
      : bucketBounds(previous + offset * 86_400, market, 1440).open;
    if (candidate <= previous) continue;
    if (candidate >= next) return false;
    if (evaluateMarketSession(market, candidate * 1000).allowed) return true;
  }
  return false;
}
function candleSecondsFor(timeframe: Timeframe, candle: Candle): number { return candle.closeTime ? candle.closeTime - candle.time : timeframe === '1M' ? 30 * 86_400 : ({ '1m': 60, '3m': 180, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '4h': 14_400, '1d': 86_400, '1w': 604_800 }[timeframe]); }
function closeTime(timeframe: Timeframe, candle: Candle): number { return candle.closeTime ?? candle.time + candleSecondsFor(timeframe, candle); }
function midpointCandles(bid: Candle[], ask: Candle[]): Candle[] {
  assertAlignedQuotes(bid, ask);
  return bid.map((bar, index) => {
    const quote = ask[index]!;
    return {
      time: bar.time,
      ...(bar.closeTime !== undefined && quote.closeTime === bar.closeTime ? { closeTime: bar.closeTime } : {}),
      open: (bar.open + quote.open) / 2,
      high: (bar.high + quote.high) / 2,
      low: (bar.low + quote.low) / 2,
      close: (bar.close + quote.close) / 2,
      volume: bar.volume,
    };
  });
}

function assertAlignedQuotes(bid: Candle[], ask: Candle[]): void {
  if (bid.length !== ask.length || bid.some((bar, index) => bar.time !== ask[index]?.time)) throw new Error('Bid and ask imports must contain aligned timestamps.');
  if (bid.some((bar, index) => {
    const askBar = ask[index]!;
    return askBar.open < bar.open || askBar.high < bar.high || askBar.low < bar.low || askBar.close < bar.close
      || (askBar.closeTime !== undefined && bar.closeTime !== undefined && askBar.closeTime !== bar.closeTime);
  })) throw new Error('Ask prices cannot be below corresponding bid prices.');
}

// Enforce only tick or precision details explicitly declared for this registry symbol.
function validateDeclaredPriceScale(candles: Candle[], market: Market): void {
  for (const candle of candles) for (const price of [candle.open, candle.high, candle.low, candle.close]) {
    if (market.tickSize && Math.abs(price / market.tickSize - Math.round(price / market.tickSize)) > 1e-7) {
      throw new Error(`CSV prices do not match the declared tick size for ${market.symbol}.`);
    }
    if (market.pricePrecision !== undefined && Math.abs(price - Number(price.toFixed(market.pricePrecision))) > 1e-9) {
      throw new Error(`CSV prices do not match the declared precision for ${market.symbol}.`);
    }
  }
}

// Report only instrument specifications declared in the registry; absent values remain visibly unknown.
function instrumentSpecification(market: Market): HistoricalDataResult['instrumentSpec'] {
  return { marketType: market.marketType, ...(market.instrumentType ? { instrumentType: market.instrumentType } : {}),
    quoteCurrency: market.priceCurrency ?? market.quoteAsset,
    ...(market.pricePrecision !== undefined ? { pricePrecision: market.pricePrecision } : {}),
    ...(market.tickSize !== undefined ? { tickSize: market.tickSize } : {}),
    ...(market.contractSize !== undefined ? { contractSize: market.contractSize } : {}) };
}
