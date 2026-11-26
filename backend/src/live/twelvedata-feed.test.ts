import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TwelveDataFeed, TWELVE_DATA_WS_URL, twelveDataBackoffDelayMs } from './twelvedata-feed';
import type { LiveSocket, SocketEvent } from './socket';
import type { FeedStatus, Tick } from './types';

class FakeSocket implements LiveSocket {
  readonly sent: Array<Record<string, unknown>> = [];
  closeCalls = 0;
  private readonly listeners = new Map<SocketEvent, Array<(data?: unknown) => void>>();
  on(event: SocketEvent, listener: (data?: unknown) => void): void { this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]); }
  send(data: string): void { this.sent.push(JSON.parse(data) as Record<string, unknown>); }
  close(): void { this.closeCalls += 1; }
  emit(event: SocketEvent, data?: unknown): void { for (const listener of this.listeners.get(event) ?? []) listener(data); }
}

// Exercise provider protocol handling without connecting to Twelve Data or using a credential.
describe('Twelve Data live feed', () => {
  let sockets: FakeSocket[];
  let feed: TwelveDataFeed;

  beforeEach(() => {
    vi.useFakeTimers();
    sockets = [];
    feed = new TwelveDataFeed({
      apiKey: 'server-only-test-key', maxSymbols: 2, staleMs: 10_000, random: () => 0.5,
      createSocket: (url) => {
        expect(url).toBe(`${TWELVE_DATA_WS_URL}?apikey=server-only-test-key`);
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
    });
  });

  afterEach(async () => { await feed.close(); vi.useRealTimers(); });

  function open(index = sockets.length - 1): FakeSocket {
    const socket = sockets[index]!;
    socket.emit('open');
    return socket;
  }

  it('maps supported instruments and enforces the subscription limit', () => {
    expect(feed.supports('EURUSD')).toBe(true);
    expect(feed.supports('SPX500')).toBe(false);
    expect(() => feed.subscribe(['EURUSD', 'GBPUSD', 'AUDUSD'])).toThrow('Twelve Data subscriptions are limited to 2 symbols.');
  });

  it('subscribes with mapped symbols, sends heartbeat and emits validated ticks', () => {
    const ticks: Tick[] = [];
    feed.onTick((tick) => ticks.push(tick));
    feed.subscribe(['EURUSD']);
    const socket = open();
    expect(socket.sent[0]).toEqual({ action: 'subscribe', params: { symbols: 'EUR/USD' } });
    vi.advanceTimersByTime(10_000);
    expect(socket.sent.at(-1)).toEqual({ action: 'heartbeat' });
    socket.emit('message', JSON.stringify({ event: 'price', symbol: 'EUR/USD', timestamp: 1_800_000_000, price: 1.12 }));
    expect(ticks).toEqual([{ symbol: 'EURUSD', price: 1.12, volume: null, timestamp: 1_800_000_000_000 }]);
  });

  it('unsubscribes, reconnects with jitter and resubscribes desired symbols', () => {
    feed.subscribe(['EURUSD']);
    const first = open(0);
    feed.subscribe(['GBPUSD']);
    expect(first.sent.at(-1)).toEqual({ action: 'subscribe', params: { symbols: 'GBP/USD' } });
    feed.unsubscribe(['GBPUSD']);
    expect(first.sent.at(-1)).toEqual({ action: 'unsubscribe', params: { symbols: 'GBP/USD' } });
    first.emit('close');
    expect(feed.status()).toBe('reconnecting');
    vi.advanceTimersByTime(750);
    expect(sockets).toHaveLength(2);
    expect(open(1).sent[0]).toEqual({ action: 'subscribe', params: { symbols: 'EUR/USD' } });
    expect(feed.diagnostics().reconnects).toBe(1);
  });

  it('keeps status changes and backoff bounded', () => {
    const states: FeedStatus[] = [];
    feed.onStatus((status) => states.push(status));
    feed.subscribe(['EURUSD']);
    open().emit('close');
    expect(states).toEqual(['connected', 'reconnecting']);
    expect(twelveDataBackoffDelayMs(20, 1_000, 30_000, () => 1)).toBe(30_000);
  });
});
