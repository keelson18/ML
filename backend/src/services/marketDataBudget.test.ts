import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '../config';
import { MarketDataProviderError, clearMarketDataCache, fetchMarketData, getProviderBackoffSnapshots, resetProviderBackoffsForTests } from './marketDataService';

const original = { massiveApiKey: config.massiveApiKey, twelveDataApiKey: config.twelveDataApiKey };

function twelveDataOk(input: string | URL | Request): Response {
  const symbol = new URL(String(input)).searchParams.get('symbol');
  return new Response(JSON.stringify({ status: 'ok', meta: { symbol }, values: [{ datetime: '2026-10-03 12:00:00', open: '100', high: '102', low: '99', close: '101', volume: '50' }] }), { status: 200 });
}

function massiveOk(input: string | URL | Request): Response {
  const url = String(input);
  const ticker = decodeURIComponent(new URL(url).pathname.match(/\/ticker\/([^/]+)\//)?.[1] ?? '');
  return new Response(JSON.stringify({ status: 'OK', ticker, results: [{ t: 1_791_028_800_000, o: 100, h: 102, l: 99, c: 101, v: 50 }] }), { status: 200 });
}

beforeEach(() => {
  config.massiveApiKey = 'test-key';
  config.twelveDataApiKey = 'test-twelve-key';
  resetProviderBackoffsForTests();
  clearMarketDataCache();
});

afterEach(() => {
  vi.unstubAllGlobals();
  Object.assign(config, original);
  resetProviderBackoffsForTests();
  clearMarketDataCache();
});

// App tests verify removal of provider-plan quotas while retaining provider 429 handling.
describe('provider-directed market data backoff', () => {
  it('does not impose an application request quota on Massive', async () => {
    const fetchMock = vi.fn().mockImplementation((input: string | URL | Request) => Promise.resolve(massiveOk(input)));
    vi.stubGlobal('fetch', fetchMock);
    await fetchMarketData('AAPL', '1h', 100);
    await fetchMarketData('AAPL', '4h', 100);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not impose an application daily or per-minute credit cap on Twelve Data', async () => {
    const fetchMock = vi.fn().mockImplementation((input: string | URL | Request) => Promise.resolve(twelveDataOk(input)));
    vi.stubGlobal('fetch', fetchMock);
    await fetchMarketData('XAUUSD', '1h', 100);
    await fetchMarketData('XAUUSD', '4h', 100);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('preserves provider 429 status and Retry-After backoff diagnostics', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{"status":"ERROR"}', { status: 429, headers: { 'retry-after': '30' } }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(fetchMarketData('AAPL', '1h', 100)).rejects.toBeInstanceOf(MarketDataProviderError);
    expect(getProviderBackoffSnapshots().massive.backoffUntil).not.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('records Binance.US 429 backoff and exposes it in provider diagnostics', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{"code":-1003}', {
      status: 429,
      headers: { 'retry-after': '15' },
    }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(fetchMarketData('BTCUSD', '1h', 100)).rejects.toBeInstanceOf(MarketDataProviderError);
    expect(getProviderBackoffSnapshots().binanceUs.backoffUntil).not.toBeNull();
  });
});
