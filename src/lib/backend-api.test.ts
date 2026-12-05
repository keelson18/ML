import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchBackendHealth, fetchCanonicalMarketData, requestBackendDecision, runTraderAutopilotNow } from './backend-api';
import { supabase } from './supabase';

vi.mock('./supabase', () => ({
  supabase: { auth: { getSession: vi.fn() } },
}));

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.mocked(supabase.auth.getSession).mockResolvedValue({
    data: { session: { access_token: 'test-token' } },
    error: null,
  } as Awaited<ReturnType<typeof supabase.auth.getSession>>);
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

describe('authenticated backend responses', () => {
  it('requests health through the shared API proxy with authentication', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ schema: { ok: true, missing: [] } }), { status: 200 }));
    await expect(fetchBackendHealth()).resolves.toEqual({ schema: { ok: true, missing: [] } });
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/v1/me/health');
    expect(new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get('Authorization')).toBe('Bearer test-token');
  });

  it('reports an empty successful response clearly', async () => {
    fetchMock.mockResolvedValue(new Response('', { status: 200 }));
    await expect(fetchCanonicalMarketData('BTCUSD', '1h')).rejects.toThrow(
      'The backend returned an empty or invalid response.',
    );
  });

  it('reports an empty server error as an unreachable backend', async () => {
    fetchMock.mockResolvedValue(new Response('', { status: 500 }));
    await expect(fetchCanonicalMarketData('BTCUSD', '1h')).rejects.toThrow(
      'The trading backend is unreachable. Check that it is running, then retry.',
    );
  });

  it('turns browser connection failures into an actionable backend startup message', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(fetchCanonicalMarketData('BTCUSD', '1h')).rejects.toThrow(
      'The trading backend is unreachable. Run `npm run dev` to start the API and web app, then retry.',
    );
  });

  it('does not expose an HTML proxy error body', async () => {
    fetchMock.mockResolvedValue(new Response('<html>upstream details</html>', { status: 502 }));
    await expect(fetchCanonicalMarketData('BTCUSD', '1h')).rejects.toThrow(
      'The trading backend is unreachable. Check that it is running, then retry.',
    );
  });

  it('prefers the backend error message', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: 'Invalid request.' }), { status: 400 }));
    await expect(fetchCanonicalMarketData('BTCUSD', '1h')).rejects.toThrow('Invalid request.');
  });

  it('returns valid JSON payloads', async () => {
    const marketData = { symbol: 'BTCUSD', timeframe: '1h', candles: [], fetchedAt: 1, stale: false };
    fetchMock.mockResolvedValue(new Response(JSON.stringify(marketData), { status: 200 }));
    await expect(fetchCanonicalMarketData('BTCUSD', '1h')).resolves.toEqual(marketData);
  });

  it('preserves authentication status handling for empty 401 responses', async () => {
    fetchMock.mockResolvedValue(new Response('', { status: 401 }));
    await expect(fetchCanonicalMarketData('BTCUSD', '1h')).rejects.toThrow('Backend request failed (401).');
  });

  it('preserves backend authentication error messages', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: 'Authentication required.' }), { status: 401 }));
    await expect(fetchCanonicalMarketData('BTCUSD', '1h')).rejects.toThrow('Authentication required.');
  });

  it('sends Run now as an authenticated bodyless POST', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ queued: true }), { status: 200 }));
    await runTraderAutopilotNow();
    const init = fetchMock.mock.calls[0]?.[1];
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).has('Content-Type')).toBe(false);
  });

  it('sends the chart candle snapshot and revision to the authenticated decision endpoint', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ decision: { result: { decision: 'NO_TRADE' } } }), { status: 200 }));
    const candles = [{ time: 1_700_000_000, open: 10, high: 12, low: 9, close: 11, volume: 3 }];
    await requestBackendDecision('BTCUSD', '1h', candles, 7);
    const [path, init] = fetchMock.mock.calls[0] ?? [];
    expect(path).toBe('/api/v1/decisions/analyze');
    expect(JSON.parse(String(init?.body))).toEqual({ symbol: 'BTCUSD', timeframe: '1h', candles, seriesRevision: 7 });
  });
});
