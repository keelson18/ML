import { z } from 'zod';
import { getMarket } from '../../../src/lib/markets';
import { internalSymbolFromTwelveData, twelveDataSymbol } from '../domain/LiveSymbolMap';
import { config } from '../config';
import { evaluateMarketSession, marketSessionCalendarFor } from '../trader/sessions';
import { createNodeSocket, type LiveSocket, type SocketFactory } from './socket';
import type { FeedStatus, LiveFeed, Tick } from './types';

// Twelve Data provides price ticks; bars remain the responsibility of the shared gateway aggregator.
export const TWELVE_DATA_WS_URL = 'wss://ws.twelvedata.com/v1/quotes/price';
const priceMessageSchema = z.object({ event: z.literal('price'), symbol: z.string().min(1), timestamp: z.number().finite(), price: z.number().finite().positive() });
const statusMessageSchema = z.object({ event: z.string(), status: z.string().optional(), success: z.array(z.unknown()).optional(), fails: z.array(z.unknown()).optional() });

type Timer = ReturnType<typeof setTimeout>;
type Listener<T> = (value: T) => void;

export interface TwelveDataFeedOptions {
  apiKey: string;
  maxSymbols: number;
  staleMs: number;
  createSocket?: SocketFactory;
  now?: () => number;
  random?: () => number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
}

export function twelveDataBackoffDelayMs(attempt: number, baseMs: number, maxMs: number, random: () => number): number {
  const capped = Math.min(maxMs, baseMs * 2 ** attempt);
  return capped / 2 + random() * (capped / 2);
}

export class TwelveDataFeed implements LiveFeed {
  readonly id = 'twelvedata' as const;
  private readonly desired = new Set<string>();
  private readonly tickListeners = new Set<Listener<Tick>>();
  private readonly statusListeners = new Set<Listener<FeedStatus>>();
  private readonly createSocket: SocketFactory;
  private readonly now: () => number;
  private readonly random: () => number;
  private socket?: LiveSocket;
  private reconnectTimer?: Timer;
  private heartbeatTimer?: Timer;
  private staleTimer?: Timer;
  private state: FeedStatus = 'down';
  private attempt = 0;
  private reconnects = 0;
  private ticks = 0;
  private malformed = 0;
  private lastMessageAt = 0;
  private lastTickAt: number | null = null;
  private closed = false;

  constructor(private readonly options: TwelveDataFeedOptions) {
    this.createSocket = options.createSocket ?? createNodeSocket;
    this.now = options.now ?? Date.now;
    this.random = options.random ?? Math.random;
  }

  supports(symbol: string): boolean {
    return twelveDataSymbol(symbol) !== undefined;
  }

  limits() {
    return { maxSymbols: this.options.maxSymbols };
  }

  status(): FeedStatus {
    return this.state;
  }

  diagnostics() {
    return { ticks: this.ticks, malformed: this.malformed, reconnects: this.reconnects, subscribedSymbols: this.desired.size, lastTickAt: this.lastTickAt };
  }

  subscribe(symbols: readonly string[]): void {
    if (this.closed) return;
    const additions = [...new Set(symbols)].filter((symbol) => this.supports(symbol) && !this.desired.has(symbol));
    if (this.desired.size + additions.length > this.options.maxSymbols) {
      throw new Error(`Twelve Data subscriptions are limited to ${this.options.maxSymbols} symbols.`);
    }
    for (const symbol of additions) this.desired.add(symbol);
    if (additions.length && this.state === 'connected') this.sendSubscription('subscribe', additions);
    if (this.desired.size && !this.socket && !this.reconnectTimer) this.connect();
  }

  unsubscribe(symbols: readonly string[]): void {
    const removed = [...new Set(symbols)].filter((symbol) => this.desired.delete(symbol));
    if (removed.length && this.state === 'connected') this.sendSubscription('unsubscribe', removed);
    if (!this.desired.size) this.teardown();
  }

  onTick(listener: Listener<Tick>): () => void {
    this.tickListeners.add(listener);
    return () => this.tickListeners.delete(listener);
  }

  onStatus(listener: Listener<FeedStatus>): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  async close(): Promise<void> {
    this.closed = true;
    this.desired.clear();
    this.teardown();
  }

  private connect(): void {
    const socket = this.createSocket(`${TWELVE_DATA_WS_URL}?apikey=${encodeURIComponent(this.options.apiKey)}`);
    this.socket = socket;
    socket.on('open', () => {
      if (this.socket !== socket) return;
      this.attempt = 0;
      this.lastMessageAt = this.now();
      this.setStatus('connected');
      this.sendSubscription('subscribe', [...this.desired]);
      this.heartbeatTimer = setInterval(() => {
        if (this.socket === socket) socket.send(JSON.stringify({ action: 'heartbeat' }));
      }, 10_000);
      this.staleTimer = setInterval(() => {
        // Do not treat silence during a known market closure as a failed feed.
        if (this.socket === socket && this.hasOpenSubscribedMarket() && this.now() - this.lastMessageAt > this.options.staleMs) socket.close();
      }, Math.max(100, Math.floor(this.options.staleMs / 2)));
    });
    socket.on('message', (data) => {
      if (this.socket !== socket || typeof data !== 'string') return;
      this.lastMessageAt = this.now();
      this.handleMessage(data);
    });
    socket.on('close', () => this.disconnect(socket));
    socket.on('error', () => {
      this.disconnect(socket);
      socket.close();
    });
  }

  private handleMessage(data: string): void {
    let parsed: unknown;
    try { parsed = JSON.parse(data); } catch { this.malformed += 1; return; }
    const price = priceMessageSchema.safeParse(parsed);
    if (price.success) {
      const symbol = internalSymbolFromTwelveData(price.data.symbol);
      if (!symbol || !this.desired.has(symbol)) return;
      const timestamp = price.data.timestamp < 10_000_000_000 ? price.data.timestamp * 1000 : price.data.timestamp;
      const tick: Tick = { symbol, price: price.data.price, volume: null, timestamp };
      this.lastTickAt = timestamp;
      this.ticks += 1;
      for (const listener of this.tickListeners) listener(tick);
      return;
    }
    if (!statusMessageSchema.safeParse(parsed).success) this.malformed += 1;
  }

  private sendSubscription(action: 'subscribe' | 'unsubscribe', symbols: readonly string[]): void {
    const mapped = symbols.map((symbol) => twelveDataSymbol(symbol)).filter((symbol): symbol is string => Boolean(symbol));
    if (mapped.length) this.socket?.send(JSON.stringify({ action, params: { symbols: mapped.join(',') } }));
  }

  private hasOpenSubscribedMarket(): boolean {
    return [...this.desired].some((symbol) => {
      const market = getMarket(symbol);
      if (!market) return false;
      if (market.marketType === 'crypto') return true;
      const calendar = marketSessionCalendarFor(market);
      return Boolean(calendar && evaluateMarketSession(market, this.now()).allowed);
    });
  }

  private disconnect(socket: LiveSocket): void {
    if (this.socket !== socket) return;
    this.socket = undefined;
    this.clearTimers();
    if (this.closed || !this.desired.size) { this.setStatus('down'); return; }
    this.setStatus('reconnecting');
    this.reconnects += 1;
    const delay = twelveDataBackoffDelayMs(this.attempt++, this.options.baseBackoffMs ?? 1_000, this.options.maxBackoffMs ?? 30_000, this.random);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      if (!this.closed && this.desired.size) this.connect();
    }, delay);
  }

  private clearTimers(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.staleTimer) clearInterval(this.staleTimer);
    this.heartbeatTimer = undefined;
    this.staleTimer = undefined;
  }

  private teardown(): void {
    this.clearTimers();
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    const socket = this.socket;
    this.socket = undefined;
    socket?.close();
    this.attempt = 0;
    this.setStatus('down');
  }

  private setStatus(next: FeedStatus): void {
    if (this.state === next) return;
    this.state = next;
    for (const listener of this.statusListeners) listener(next);
  }
}

// Build server-side feeds only when explicitly enabled; the Twelve Data credential never enters gateway messages.
export function configuredTwelveDataFeed(maxSymbols = config.liveFeed.twelveData.maxSymbols, staleMs = config.liveFeed.staleMs): TwelveDataFeed | undefined {
  return config.liveFeed.enabled && config.twelveDataApiKey
    ? new TwelveDataFeed({ apiKey: config.twelveDataApiKey, maxSymbols, staleMs })
    : undefined;
}
