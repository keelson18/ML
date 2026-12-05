import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '../config';
import { getMarket } from '../../../src/lib/markets';
import { fetchMarketData, fetchHistoricalMarketData, clearMarketDataCache, getCachedCandleFreshness, resetProviderBackoffsForTests } from './marketDataService';

const originalMassiveKey = config.massiveApiKey;
const originalTwelveDataKey = config.twelveDataApiKey;
const originalMaxCacheEntries = config.marketDataCacheMaxEntries;
const originalMaxStaleMultiplier = config.marketDataMaxStaleTtlMultiplier;
const btcMarket = getMarket('BTCUSD');
const ethMarket = getMarket('ETHUSD');
const originalBtcProvider = btcMarket?.provider;
const originalBtcSourceSymbol = btcMarket?.sourceSymbol;
const originalBtcExchange = btcMarket?.exchange;
const originalEthProvider = ethMarket?.provider;
const originalEthSourceSymbol = ethMarket?.sourceSymbol;
const originalEthExchange = ethMarket?.exchange;
resetProviderBackoffsForTests();

const ALIGNED_HOUR_MS = Math.floor(1_700_000_000 / 3_600) * 3_600 * 1_000;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

// Build a valid one-candle Massive response with a caller-selected timestamp.
function massiveResponse(time = ALIGNED_HOUR_MS, status = 200): Response {
  return new Response(JSON.stringify({
    status: status === 200 ? 'OK' : 'ERROR',
    ticker: 'X:BTCUSD',
    results: status === 200 ? [{ t: time, o: 100, h: 102, l: 99, c: 101, v: 50 }] : undefined,
  }), { status });
}

beforeEach(() => {
  if (btcMarket) { btcMarket.provider = 'massive'; btcMarket.sourceSymbol = 'X:BTCUSD'; btcMarket.exchange = 'Massive'; }
  if (ethMarket) { ethMarket.provider = 'massive'; ethMarket.sourceSymbol = 'X:ETHUSD'; ethMarket.exchange = 'Massive'; }
});

afterEach(() => {
  vi.unstubAllGlobals();
  config.massiveApiKey = originalMassiveKey;
  config.twelveDataApiKey = originalTwelveDataKey;
  config.marketDataCacheMaxEntries = originalMaxCacheEntries;
  config.marketDataMaxStaleTtlMultiplier = originalMaxStaleMultiplier;
  if (btcMarket && originalBtcProvider) {
    btcMarket.provider = originalBtcProvider;
    if (originalBtcSourceSymbol) btcMarket.sourceSymbol = originalBtcSourceSymbol;
    else delete btcMarket.sourceSymbol;
    if (originalBtcExchange) btcMarket.exchange = originalBtcExchange;
  }
  if (ethMarket && originalEthProvider) {
    ethMarket.provider = originalEthProvider;
    if (originalEthSourceSymbol) ethMarket.sourceSymbol = originalEthSourceSymbol;
    else delete ethMarket.sourceSymbol;
    if (originalEthExchange) ethMarket.exchange = originalEthExchange;
  }
  vi.useRealTimers();
  clearMarketDataCache();
  resetProviderBackoffsForTests();
});

describe('market data instrument mapping', () => {
  // Historical aggregate pagination must preserve every page and keep credentials in headers.
  it('fetches a bounded Massive date range across continuation pages', async () => {
    config.massiveApiKey = 'test-key';
    const firstTime = Math.floor(1_700_000_000 / 3_600) * 3_600;
    const secondTime = firstTime + 3_600;
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: 'OK', ticker: 'X:BTCUSD',
        results: [{ t: firstTime * 1000, o: 100, h: 102, l: 99, c: 101, v: 10 }],
        next_url: 'https://api.massive.com/v2/aggs/ticker/X%3ABTCUSD/range/1/hour/next?cursor=page-two' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: 'OK', ticker: 'X:BTCUSD',
        results: [{ t: secondTime * 1000, o: 101, h: 103, l: 100, c: 102, v: 11 }] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await fetchHistoricalMarketData('BTCUSD', '1h', firstTime * 1000, (secondTime + 1) * 1000);

    expect(result.candles.map(({ time }) => time)).toEqual([firstTime, secondTime]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.every(([, init]) => (init as RequestInit).headers !== undefined)).toBe(true);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(`/${firstTime * 1000}/${(secondTime + 1) * 1000}?`);
  });

  it('requests true USD crypto data using the Massive source ticker', async () => {
    config.massiveApiKey = 'test-key';
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      status: 'OK',
      ticker: 'X:BTCUSD',
      results: [{ t: ALIGNED_HOUR_MS, o: 100, h: 102, l: 99, c: 101, v: 50 }],
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await fetchMarketData('BTCUSD', '1h', 100);
    const requestUrl = String(fetchMock.mock.calls[0][0]);

    expect(requestUrl).toContain('/ticker/X%3ABTCUSD/');
    expect(result.instrument).toMatchObject({ canonicalSymbol: 'BTCUSD', sourceSymbol: 'X:BTCUSD', quoteAsset: 'USD' });
    expect(result.identity).toMatchObject({ canonicalSymbol: 'BTCUSD', sourceSymbol: 'X:BTCUSD', provider: 'massive' });
    expect(result.dataset).toMatchObject({ provider: 'massive', sourceInstrument: 'X:BTCUSD', quoteCurrency: 'USD', timeframe: '1h' });
  });

  it('requests the newest Massive bars and returns them in chronological order', async () => {
    config.massiveApiKey = 'test-key';
    const newest = Math.floor(Date.now() / 3_600_000) * 3_600_000 - 3_600_000;
    const older = newest - 3_600_000;
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      status: 'OK',
      ticker: 'X:BTCUSD',
      results: [
        { t: newest, o: 101, h: 103, l: 100, c: 102, v: 50 },
        { t: older, o: 100, h: 102, l: 99, c: 101, v: 40 },
      ],
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await fetchMarketData('BTCUSD', '1h', 2);

    expect(new URL(String(fetchMock.mock.calls[0][0])).searchParams.get('sort')).toBe('desc');
    expect(result.candles.map(({ time }) => time)).toEqual([older / 1000, newest / 1000]);
  });

  it('maps BTCUSD through Twelve Data using the verified BTC/USD source symbol', async () => {
    if (!btcMarket) throw new Error('BTCUSD market missing.');
    btcMarket.provider = 'twelvedata';
    btcMarket.sourceSymbol = 'BTC/USD';
    btcMarket.exchange = 'Twelve Data';
    config.twelveDataApiKey = 'server-twelve-key';
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      status: 'ok', meta: { symbol: 'BTC/USD' },
      values: [{ datetime: '2026-10-14 20:00:00', open: '100', high: '102', low: '99', close: '101', volume: '50' }],
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await fetchMarketData('BTCUSD', '4h', 1);

    expect(new URL(String(fetchMock.mock.calls[0][0])).searchParams.get('symbol')).toBe('BTC/USD');
    expect(result.instrument).toMatchObject({ canonicalSymbol: 'BTCUSD', sourceSymbol: 'BTC/USD', provider: 'twelvedata' });
    expect(result.dataset).toMatchObject({ provider: 'twelvedata', sourceInstrument: 'BTC/USD', quoteCurrency: 'USD', timeframe: '4h' });
  });

  it('builds supported 3m candles from consecutive Twelve Data 1m candles', async () => {
    if (!btcMarket) throw new Error('BTCUSD market missing.');
    btcMarket.provider = 'twelvedata';
    btcMarket.sourceSymbol = 'BTC/USD';
    btcMarket.exchange = 'Twelve Data';
    config.twelveDataApiKey = 'server-twelve-key';
    const start = Date.parse('2026-10-14T20:00:00Z');
    const values = Array.from({ length: 6 }, (_, index) => {
      const minute = index + 1;
      return {
        datetime: new Date(start + index * 60_000).toISOString().replace('T', ' ').slice(0, 19),
        open: String(100 + index), high: String(102 + index), low: String(99 + index),
        close: String(101 + index), volume: String(minute),
      };
    }).reverse();
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      status: 'ok', meta: { symbol: 'BTC/USD' }, values,
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await fetchMarketData('BTCUSD', '3m', 2);

    const request = new URL(String(fetchMock.mock.calls[0][0]));
    expect(request.searchParams.get('interval')).toBe('1min');
    expect(request.searchParams.get('outputsize')).toBe('6');
    expect(result.candles).toEqual([
      { time: start / 1000, open: 100, high: 104, low: 99, close: 103, volume: 6 },
      { time: (start + 180_000) / 1000, open: 103, high: 107, low: 102, close: 106, volume: 15 },
    ]);
  });

  it('does not emit a 3m candle while its bucket is still open', async () => {
    if (!btcMarket) throw new Error('BTCUSD market missing.');
    btcMarket.provider = 'twelvedata';
    btcMarket.sourceSymbol = 'BTC/USD';
    btcMarket.exchange = 'Twelve Data';
    config.twelveDataApiKey = 'server-twelve-key';
    const start = Date.parse('2026-10-14T20:00:00Z');
    vi.useFakeTimers();
    vi.setSystemTime(new Date(start + 90_000));
    const values = [start - 180_000, start - 120_000, start - 60_000, start, start + 60_000]
      .map((time, index) => ({
        datetime: new Date(time).toISOString().replace('T', ' ').slice(0, 19),
        open: String(100 + index), high: String(102 + index), low: String(99 + index),
        close: String(101 + index), volume: '1',
      })).reverse();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      status: 'ok', meta: { symbol: 'BTC/USD' }, values,
    }), { status: 200 })));

    const result = await fetchMarketData('BTCUSD', '3m', 5);

    expect(result.candles).toEqual([
      { time: (start - 180_000) / 1000, open: 100, high: 104, low: 99, close: 103, volume: 3 },
    ]);
  });

  it('does not create a 3m candle across a missing one-minute source bar', async () => {
    if (!btcMarket) throw new Error('BTCUSD market missing.');
    btcMarket.provider = 'twelvedata';
    btcMarket.sourceSymbol = 'BTC/USD';
    btcMarket.exchange = 'Twelve Data';
    config.twelveDataApiKey = 'server-twelve-key';
    const start = Date.parse('2026-10-14T20:00:00Z');
    const values = [0, 2, 3, 4, 5].map((minute) => ({
      datetime: new Date(start + minute * 60_000).toISOString().replace('T', ' ').slice(0, 19),
      open: '100', high: '102', low: '99', close: '101', volume: '1',
    })).reverse();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      status: 'ok', meta: { symbol: 'BTC/USD' }, values,
    }), { status: 200 })));

    const result = await fetchMarketData('BTCUSD', '3m', 2);

    expect(result.candles).toEqual([
      { time: (start + 180_000) / 1000, open: 100, high: 102, low: 99, close: 101, volume: 3 },
    ]);
  });

  it('changes dataset identity when a provider corrects candle content at the same timestamps', async () => {
    config.massiveApiKey = 'test-key';
    let close = 101;
    vi.stubGlobal('fetch', vi.fn().mockImplementation(() => new Response(JSON.stringify({
      status: 'OK', ticker: 'X:BTCUSD',
      results: [{ t: ALIGNED_HOUR_MS, o: 100, h: 102, l: 99, c: close, v: 50 }],
    }), { status: 200 })));

    const original = await fetchMarketData('BTCUSD', '1h', 1);
    close = 100.5;
    clearMarketDataCache();
    const corrected = await fetchMarketData('BTCUSD', '1h', 1);

    expect(original.dataset.startTimestamp).toBe(corrected.dataset.startTimestamp);
    expect(original.dataset.endTimestamp).toBe(corrected.dataset.endTimestamp);
    expect(original.dataset.dataVersion).not.toBe(corrected.dataset.dataVersion);
    expect(original.dataset.id).not.toBe(corrected.dataset.id);
    expect(corrected.identity.dataVersion).toBe(corrected.dataset.dataVersion);
  });

  it('sends the Massive key in an Authorization header, never in the URL', async () => {
    config.massiveApiKey = 'server-test-key';
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      status: 'OK',
      ticker: 'X:BTCUSD',
      results: [{ t: ALIGNED_HOUR_MS, o: 100, h: 102, l: 99, c: 101, v: 50 }],
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await fetchMarketData('BTCUSD', '1h', 100);
    const [requestUrl, requestInit] = fetchMock.mock.calls[0];

    expect(String(requestUrl)).not.toContain('server-test-key');
    expect(requestInit?.headers).toMatchObject({ Authorization: 'Bearer server-test-key' });
  });

  it('uses the Twelve Data source symbol for XAUUSD', async () => {
    config.twelveDataApiKey = 'server-twelve-key';
    const fetchMock = vi.fn().mockImplementation((input: string | URL | Request) => {
      const requestedSymbol = new URL(String(input)).searchParams.get('symbol');
      return Promise.resolve(new Response(JSON.stringify({
        status: 'ok',
        meta: { symbol: requestedSymbol },
        values: [{ datetime: '2026-10-03 12:00:00', open: '100', high: '102', low: '99', close: '101', volume: '50' }],
      }), { status: 200 }));
    });
    vi.stubGlobal('fetch', fetchMock);

    const xauUsd = await fetchMarketData('XAUUSD', '1h', 100);

    expect(String(fetchMock.mock.calls[0][0])).toContain('symbol=XAU%2FUSD');
    expect(xauUsd.dataset).toMatchObject({ provider: 'twelvedata', sourceInstrument: 'XAU/USD', quoteCurrency: 'USD' });
    expect(xauUsd.candles[0]?.time).toBe(Date.parse('2026-10-03T12:00:00Z') / 1000);
  });

  it('rejects provider candles when response metadata names another instrument', async () => {
    config.twelveDataApiKey = 'server-twelve-key';
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      status: 'ok',
      meta: { symbol: 'EUR/GBP' },
      values: [{ datetime: '2026-10-03 12:00:00', open: '100', high: '102', low: '99', close: '101', volume: '50' }],
    }), { status: 200 })));

    await expect(fetchMarketData('XAUUSD', '1h', 100)).rejects.toThrow('mismatched instrument metadata');
  });

  it('rejects an empty successful Massive response instead of treating it as valid market data', async () => {
    config.massiveApiKey = 'test-key';
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ status: 'OK', ticker: 'X:BTCUSD', results: [] }), { status: 200 })));

    await expect(fetchMarketData('BTCUSD', '1h', 100)).rejects.toThrow('Massive returned no candles');
  });

  it('rejects future-dated provider candles and UTC-misaligned crypto bars', async () => {
    config.massiveApiKey = 'test-key';
    const future = Math.ceil(Date.now() / 3_600_000) * 3_600_000 + 3_600_000;
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      status: 'OK', ticker: 'X:BTCUSD', results: [{ t: future, o: 100, h: 102, l: 99, c: 101, v: 50 }],
    }), { status: 200 })));
    await expect(fetchMarketData('BTCUSD', '1h', 1)).rejects.toThrow('future-dated');

    clearMarketDataCache();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      status: 'OK', ticker: 'X:BTCUSD', results: [{ t: ALIGNED_HOUR_MS + 60_000, o: 100, h: 102, l: 99, c: 101, v: 50 }],
    }), { status: 200 })));
    await expect(fetchMarketData('BTCUSD', '1h', 1)).rejects.toThrow('misaligned');
  });

  it('rejects duplicate provider candle open times instead of overwriting evidence', async () => {
    config.massiveApiKey = 'test-key';
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      status: 'OK', ticker: 'X:BTCUSD', results: [
        { t: ALIGNED_HOUR_MS, o: 100, h: 102, l: 99, c: 101, v: 50 },
        { t: ALIGNED_HOUR_MS, o: 101, h: 103, l: 100, c: 102, v: 40 },
      ],
    }), { status: 200 })));
    await expect(fetchMarketData('BTCUSD', '1h', 2)).rejects.toThrow('unordered candles');
  });

  it('uses existing Twelve Data and Massive adapters for mapped on-demand market categories', async () => {
    config.twelveDataApiKey = 'test-twelve-key';
    config.massiveApiKey = 'test-massive-key';
    const fetchMock = vi.fn(async (input: URL | RequestInfo) => {
      const url = new URL(String(input));
      if (url.hostname === 'api.twelvedata.com') return new Response(JSON.stringify({
        meta: { symbol: 'EUR/USD' },
        values: [{ datetime: '2026-01-01 00:00:00', open: '1.1', high: '1.2', low: '1.0', close: '1.15', volume: '10' }],
      }), { status: 200 });
      return new Response(JSON.stringify({ status: 'OK', ticker: 'AAPL', results: [
        { t: ALIGNED_HOUR_MS, o: 100, h: 102, l: 99, c: 101, v: 50 },
      ] }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const forex = await fetchMarketData('EURUSD', '1h', 1);
    const stock = await fetchMarketData('AAPL', '1h', 1);
    expect(forex.identity.marketType).toBe('forex');
    expect(stock.identity.marketType).toBe('stock');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('rejects a USDT symbol instead of fetching a different USD instrument', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      status: 'OK',
      results: [{ t: ALIGNED_HOUR_MS, o: 100, h: 102, l: 99, c: 101, v: 50 }],
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchMarketData('BTCUSDT', '1h', 100)).rejects.toThrow('Unknown canonical instrument: BTCUSDT');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a target instrument without a supported provider adapter', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchMarketData('JP225', '1h', 100)).rejects.toThrow('No supported market-data adapter is available for JP225');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('market data cache freshness and bounds', () => {
  it('reports cached candle status as unverified when there is no cache and makes no provider request', () => {
    const result = getCachedCandleFreshness(['BTCUSD'], ['1h'], 3);
    expect(result[0]).toMatchObject({ status: 'unverified', newestClosedCandleAt: null, ageMs: null });
  });

  it('returns an unexpired cached result without another provider request', async () => {
    config.massiveApiKey = 'test-key';
    const fetchMock = vi.fn().mockImplementation((input: string | URL | Request) => {
      const symbol = decodeURIComponent(new URL(String(input)).pathname.match(/\/ticker\/([^/]+)\//)?.[1] ?? '');
      return Promise.resolve(new Response(JSON.stringify({ status: 'OK', ticker: symbol, results: [{ t: ALIGNED_HOUR_MS, o: 100, h: 102, l: 99, c: 101, v: 50 }] }), { status: 200 }));
    });
    vi.stubGlobal('fetch', fetchMock);

    const first = await fetchMarketData('BTCUSD', '1h', 100);
    const second = await fetchMarketData('BTCUSD', '1h', 100);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(first.stale).toBe(false);
    expect(second.stale).toBe(false);
    expect(second.fetchedAt).toBe(first.fetchedAt);
    expect(getCachedCandleFreshness(['BTCUSD'], ['1h'], 3)[0]?.latestClosedPrice).toBe(101);
  });

  it('deduplicates concurrent requests for the same symbol and timeframe', async () => {
    config.massiveApiKey = 'test-key';
    const older = deferred<Response>();
    const fetchMock = vi.fn().mockReturnValueOnce(older.promise);
    vi.stubGlobal('fetch', fetchMock);

    // Identical concurrent callers share one provider request regardless of origin.
    const olderRequest = fetchMarketData('BTCUSD', '1h', 100);
    const matchingRequest = fetchMarketData('BTCUSD', '1h', 100);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    older.resolve(massiveResponse(ALIGNED_HOUR_MS));
    await Promise.all([olderRequest, matchingRequest]);

    const cached = await fetchMarketData('BTCUSD', '1h', 100);
    expect(cached.candles[0]?.time).toBe(ALIGNED_HOUR_MS / 1000);
  });

  it('refetches after the timeframe TTL expires', async () => {
    config.massiveApiKey = 'test-key';
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-07T00:00:00Z'));
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(massiveResponse())
      .mockResolvedValueOnce(massiveResponse(ALIGNED_HOUR_MS + 3_600_000));
    vi.stubGlobal('fetch', fetchMock);

    const first = await fetchMarketData('BTCUSD', '1h', 100);
    await vi.advanceTimersByTimeAsync(60_001);
    const second = await fetchMarketData('BTCUSD', '1h', 100);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(second.fetchedAt).toBeGreaterThan(first.fetchedAt);
    expect(second.stale).toBe(false);
  });

  it('serves an expired result as stale only while within the configured age bound', async () => {
    config.massiveApiKey = 'test-key';
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-07T00:00:00Z'));
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(massiveResponse())
      .mockResolvedValueOnce(massiveResponse(ALIGNED_HOUR_MS, 503));
    vi.stubGlobal('fetch', fetchMock);

    const first = await fetchMarketData('BTCUSD', '1h', 100);
    await vi.advanceTimersByTimeAsync(60_001);
    const stale = await fetchMarketData('BTCUSD', '1h', 100);

    expect(stale.stale).toBe(true);
    expect(stale.fetchedAt).toBe(first.fetchedAt);
  });

  it('throws when provider failure occurs after the stale age bound', async () => {
    config.massiveApiKey = 'test-key';
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-07T00:00:00Z'));
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(massiveResponse())
      .mockResolvedValueOnce(massiveResponse(ALIGNED_HOUR_MS, 503));
    vi.stubGlobal('fetch', fetchMock);

    await fetchMarketData('BTCUSD', '1h', 100);
    await vi.advanceTimersByTimeAsync(180_001);

    await expect(fetchMarketData('BTCUSD', '1h', 100)).rejects.toThrow('Massive market data failed (503).');
  });

  it('evicts least-recently-used entries when the configured bound is reached', async () => {
    config.massiveApiKey = 'test-key';
    config.marketDataCacheMaxEntries = 1;
    const fetchMock = vi.fn().mockImplementation((input: string | URL | Request) => {
      const symbol = decodeURIComponent(new URL(String(input)).pathname.match(/\/ticker\/([^/]+)\//)?.[1] ?? '');
      return Promise.resolve(new Response(JSON.stringify({ status: 'OK', ticker: symbol, results: [{ t: ALIGNED_HOUR_MS, o: 100, h: 102, l: 99, c: 101, v: 50 }] }), { status: 200 }));
    });
    vi.stubGlobal('fetch', fetchMock);

    await fetchMarketData('BTCUSD', '1h', 100);
    await fetchMarketData('ETHUSD', '1h', 100);
    await fetchMarketData('BTCUSD', '1h', 100);

    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});
