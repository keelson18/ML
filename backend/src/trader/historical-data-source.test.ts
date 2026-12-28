// Manual imports are parsed locally, validated explicitly, and never persisted by this source.
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { CsvHistoricalDataSource, type CsvSideFile } from './historical-data-source';

function file(contents: string): CsvSideFile { return { open: () => Readable.from([Buffer.from(contents)]) }; }
function csvBars(times: number[], price = 100): string {
  return ['timestamp,open,high,low,close,volume', ...times.map((time) => `${new Date(time * 1000).toISOString()},${price},${price + 1},${price - 1},${price},2`)].join('\n');
}

describe('local CSV historical source', () => {
  // Single-file imports must declare the meaning of their prices before data can enter the source.
  it('requires an explicit side for one-file imports', () => {
    expect(() => new CsvHistoricalDataSource({ symbol: 'BTCUSD', timeframe: '1m', timezone: 'UTC', single: file('') }))
      .toThrow(/explicitly declare bid, ask, or mid/);
  });

  // A single side is clearly labelled as assumed spread and returned with a hash of the original bytes.
  it('streams and validates a one-sided file without storing the source bytes', async () => {
    const start = Math.floor(1_700_000_000 / 60) * 60;
    let opened = 0;
    const source = new CsvHistoricalDataSource({ symbol: 'BTCUSD', timeframe: '1m', timezone: 'UTC',
      singleSide: 'mid', single: { open: () => { opened += 1; return Readable.from([csvBars([start])]); } } });
    const request = { symbol: 'BTCUSD', timeframe: '1m' as const, startMs: start * 1000, endMs: (start + 60) * 1000 };
    const result = await source.load(request);
    await source.load(request);
    expect(result).toMatchObject({ provider: 'manual-csv-local', priceSide: 'mid', spreadMode: 'assumed', quality: { gaps: 0, flatBars: 0, volumeProvided: true } });
    expect(result.fileHashes?.[0]).toMatch(/^[a-f0-9]{64}$/);
    expect(opened).toBe(1);
  });

  // Missing volume is disclosed as unavailable rather than presented as measured market volume.
  it('labels imports without a volume column', async () => {
    const start = Math.floor(1_700_000_000 / 60) * 60;
    const source = new CsvHistoricalDataSource({ symbol: 'BTCUSD', timeframe: '1m', timezone: 'UTC',
      singleSide: 'bid', single: file(`timestamp,open,high,low,close\n${new Date(start * 1000).toISOString()},100,101,99,100`) });
    const result = await source.load({ symbol: 'BTCUSD', timeframe: '1m', startMs: start * 1000, endMs: (start + 60) * 1000 });
    expect(result.quality.volumeProvided).toBe(false);
  });

  // Bid and ask are retained separately and only accepted when every timestamp and quote side aligns.
  it('keeps bid and ask data separate and labels measured spread', async () => {
    const start = Math.floor(1_700_000_000 / 60) * 60;
    const times = [start, start + 60];
    const source = new CsvHistoricalDataSource({ symbol: 'BTCUSD', timeframe: '1m', timezone: 'UTC',
      bid: file(csvBars(times, 100)), ask: file(csvBars(times, 101)) });
    const result = await source.load({ symbol: 'BTCUSD', timeframe: '1m', startMs: start * 1000, endMs: (start + 120) * 1000 });
    expect(result.spreadMode).toBe('measured');
    expect(result.bidCandles?.[0]?.close).toBe(100);
    expect(result.askCandles?.[0]?.close).toBe(101);
  });

  it('builds midpoint feature candles from paired bid and ask bars', async () => {
    const start = Math.floor(1_700_000_000 / 60) * 60;
    const times = [start, start + 60];
    const source = new CsvHistoricalDataSource({ symbol: 'BTCUSD', timeframe: '1m', timezone: 'UTC',
      bid: file(csvBars(times, 100)), ask: file(csvBars(times, 102)) });
    const result = await source.load({ symbol: 'BTCUSD', timeframe: '1m', startMs: start * 1000, endMs: (start + 120) * 1000 });
    expect(result.candles[0]).toMatchObject({ open: 101, high: 102, low: 100, close: 101 });
    expect(result.bidCandles?.[0]?.close).toBe(100);
    expect(result.askCandles?.[0]?.close).toBe(102);
  });

  it('allows explicitly requested higher-timeframe warm-up to begin before the requested range', async () => {
    const start = Math.floor(1_700_000_000 / 60) * 60;
    const source = new CsvHistoricalDataSource({ symbol: 'BTCUSD', timeframe: '1m', timezone: 'UTC',
      singleSide: 'mid', single: file(csvBars([start, start + 60])) });
    const request = { symbol: 'BTCUSD', timeframe: '1m' as const, startMs: (start - 60) * 1000, endMs: (start + 120) * 1000 };
    await expect(source.load(request)).rejects.toThrow(/does not fully cover/);
    const result = await source.load({ ...request, allowPartialStart: true });
    expect(result.candles.map((candle) => candle.time)).toEqual([start, start + 60]);
  });

  it('excludes candles that have not closed by the requested end timestamp', async () => {
    const start = Math.floor(1_700_000_000 / 60) * 60;
    const source = new CsvHistoricalDataSource({ symbol: 'BTCUSD', timeframe: '1m', timezone: 'UTC',
      singleSide: 'mid', single: file(csvBars([start, start + 60, start + 120])) });
    const request = { symbol: 'BTCUSD', timeframe: '1m' as const, startMs: start * 1000, endMs: (start + 90) * 1000 };
    await expect(source.load(request)).rejects.toThrow(/closed candles/);
    const result = await source.load({ ...request, allowPartialEnd: true });
    expect(result.candles.map((candle) => candle.time)).toEqual([start]);
    expect(result.coverage.end).toBe(start + 60);
  });

  // Minute bars are aggregated only when every expected in-session source minute exists.
  it('builds complete higher-timeframe candles and preserves flat-bar diagnostics', async () => {
    const start = Math.ceil(1_700_000_000 / 900) * 900;
    const times = Array.from({ length: 15 }, (_, index) => start + index * 60);
    const flatBars = ['timestamp,open,high,low,close,volume', ...times.map((time) => `${new Date(time * 1000).toISOString()},100,100,100,100,2`)].join('\n');
    const source = new CsvHistoricalDataSource({ symbol: 'BTCUSD', timeframe: '1m', timezone: 'UTC', singleSide: 'bid', single: file(flatBars) });
    const result = await source.load({ symbol: 'BTCUSD', timeframe: '15m', startMs: start * 1000, endMs: (start + 900) * 1000 });
    expect(result.candles).toHaveLength(1);
    expect(result.candles[0]).toMatchObject({ time: start, closeTime: start + 900, open: 100, close: 100, volume: 30 });
    expect(result.quality.flatBars).toBe(1);
  });

  // New York daily sessions retain their actual local open/close across the spring DST change.
  it('aligns stock daily candles to local sessions across DST', async () => {
    const sessions = [
      { open: Date.parse('2026-03-06T14:30:00Z') / 1000, close: Date.parse('2026-03-06T21:00:00Z') / 1000 },
      { open: Date.parse('2026-03-09T13:30:00Z') / 1000, close: Date.parse('2026-03-09T20:00:00Z') / 1000 },
    ];
    const times = sessions.flatMap(({ open }) => Array.from({ length: 390 }, (_, index) => open + index * 60));
    const start = sessions[0]!.open; const end = sessions[1]!.close;
    const source = new CsvHistoricalDataSource({ symbol: 'AAPL', timeframe: '1m', timezone: 'UTC', singleSide: 'bid', single: file(csvBars(times)) });
    const result = await source.load({ symbol: 'AAPL', timeframe: '1d', startMs: start * 1000, endMs: end * 1000 });
    expect(result.candles.map(({ time, closeTime }) => [time, closeTime])).toEqual(sessions.map(({ open, close }) => [open, close]));
  });

  // DST gaps and repeated wall-clock timestamps are rejected instead of assigned guessed UTC times.
  it.each(['2026-03-08T02:30:00', '2026-11-01T01:30:00'])('rejects invalid or ambiguous local time %s', async (timestamp) => {
    const source = new CsvHistoricalDataSource({ symbol: 'BTCUSD', timeframe: '1m', timezone: 'America/New_York',
      singleSide: 'mid', single: file(`timestamp,open,high,low,close\n${timestamp},100,101,99,100`) });
    await expect(source.load({ symbol: 'BTCUSD', timeframe: '1m', startMs: 0, endMs: 10_000_000_000_000 }))
      .rejects.toThrow(/nonexistent or ambiguous/);
  });

  // Chronology and OHLC consistency are mandatory; CSV content is never evaluated as code.
  it('rejects duplicate timestamps and impossible OHLC rows', async () => {
    const start = Math.floor(1_700_000_000 / 60) * 60;
    const duplicate = `${csvBars([start])}\n${csvBars([start]).split('\n')[1]}`;
    const source = new CsvHistoricalDataSource({ symbol: 'BTCUSD', timeframe: '1m', timezone: 'UTC', singleSide: 'bid', single: file(duplicate) });
    await expect(source.load({ symbol: 'BTCUSD', timeframe: '1m', startMs: start * 1000, endMs: (start + 60) * 1000 }))
      .rejects.toThrow(/duplicate or out of chronological order/);
    const impossible = new CsvHistoricalDataSource({ symbol: 'BTCUSD', timeframe: '1m', timezone: 'UTC',
      singleSide: 'bid', single: file(`timestamp,open,high,low,close\n${new Date(start * 1000).toISOString()},100,99,101,100`) });
    await expect(impossible.load({ symbol: 'BTCUSD', timeframe: '1m', startMs: start * 1000, endMs: (start + 60) * 1000 }))
      .rejects.toThrow(/invalid timestamp, OHLC/);
  });

  // Oversized individual lines fail before parsing their contents into an unbounded row.
  it('enforces a per-row byte limit', async () => {
    const start = Math.floor(1_700_000_000 / 60) * 60;
    const content = `timestamp,open,high,low,close,volume,notes\n${new Date(start * 1000).toISOString()},100,101,99,100,1,${'x'.repeat(17_000)}`;
    const source = new CsvHistoricalDataSource({ symbol: 'BTCUSD', timeframe: '1m', timezone: 'UTC', singleSide: 'ask', single: file(content) });
    await expect(source.load({ symbol: 'BTCUSD', timeframe: '1m', startMs: start * 1000, endMs: (start + 60) * 1000 }))
      .rejects.toThrow(/row-size limit/);
  });
});
