import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LiveSocket, SocketFactory } from './socket';
import { BinanceUsFeed } from './binanceus-feed';
import { resetBinanceUsMetadataForTests, getBinanceUsMarkets } from '../services/binanceUsMarketData';

class FakeSocket implements LiveSocket {
  handlers = new Map<string, (value?: unknown) => void>();
  on(event: 'open' | 'message' | 'close' | 'error', listener: (value?: unknown) => void) { this.handlers.set(event, listener); }
  send() {}
  close() { this.handlers.get('close')?.(); }
  open() { this.handlers.get('open')?.(); }
  message(value: unknown) { this.handlers.get('message')?.(JSON.stringify(value)); }
}

afterEach(() => { vi.unstubAllGlobals(); resetBinanceUsMetadataForTests(); vi.useRealTimers(); });

describe('Binance.US live kline feed', () => {
  it('keeps forming updates separate and emits one explicitly closed candle', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ symbols: [
      { symbol: 'BTCUSD', status: 'TRADING', baseAsset: 'BTC', quoteAsset: 'USD', isSpotTradingAllowed: true },
      { symbol: 'ETHUSD', status: 'TRADING', baseAsset: 'ETH', quoteAsset: 'USD', isSpotTradingAllowed: true },
    ] }), { status: 200 })));
    await getBinanceUsMarkets();
    const socket = new FakeSocket();
    let resolveConnection!: () => void;
    const connectionCreated = new Promise<void>((resolve) => { resolveConnection = resolve; });
    const createSocket: SocketFactory = ((url: string) => {
      expect(url).toContain('/ws/btcusd@kline_1m');
      resolveConnection();
      return socket;
    }) as SocketFactory;
    const feed = new BinanceUsFeed(createSocket, () => 180_000);
    expect(feed.supports('BTCUSD')).toBe(true);
    expect(feed.supports('ETHUSD')).toBe(true);
    expect(feed.supports('ETHUSDT')).toBe(false);
    const updates: Array<{ closed: boolean; candle: { close: number } }> = [];
    feed.onKline((update) => updates.push(update));
    feed.subscribe(['BTCUSD'], ['1m']);
    await connectionCreated;
    socket.open();
    const kline = { t: 120_000, T: 179_999, s: 'BTCUSD', i: '1m', o: '10', h: '12', l: '9', c: '11', v: '4', q: '44', n: 9, V: '2', Q: '22', x: false };
    socket.message({ e: 'kline', E: 180_000, s: 'BTCUSD', k: kline });
    expect(updates).toHaveLength(1);
    expect(updates[0]?.closed).toBe(false);
    socket.message({ e: 'kline', E: 180_001, s: 'BTCUSD', k: { ...kline, x: true } });
    socket.message({ e: 'kline', E: 180_002, s: 'BTCUSD', k: { ...kline, x: true } });
    expect(updates).toHaveLength(2);
    expect(updates[1]).toMatchObject({ closed: true, candle: { close: 11 } });
    await feed.close();
  });
});
