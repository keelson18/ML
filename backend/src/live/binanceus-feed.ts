import { TIMEFRAMES, type Candle, type Timeframe } from '../../../src/lib/types';
import { getBinanceUsMarket, isCachedBinanceUsMarket } from '../services/binanceUsMarketData';
import { getMarket } from '../../../src/lib/markets';
import { config } from '../config';
import { createNodeSocket, type LiveSocket, type SocketFactory } from './socket';
import type { FeedStatus, LiveFeed, Tick } from './types';

const INTERVALS = new Set(TIMEFRAMES.map(({ value }) => value));
type KlineListener = (update: { symbol: string; timeframe: Timeframe; candle: Candle; closed: boolean; timestamp: number }) => void;

export class BinanceUsFeed implements LiveFeed {
  readonly id = 'binanceus' as const;
  private readonly sockets = new Map<string, LiveSocket>();
  private readonly desired = new Map<string, Set<Timeframe>>();
  private readonly tickListeners = new Set<(tick: Tick) => void>();
  private readonly klineListeners = new Set<KlineListener>();
  private readonly statusListeners = new Set<(status: FeedStatus) => void>();
  private readonly staleTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly attempts = new Map<string, number>();
  private readonly lastClosed = new Map<string, number>();
  private readonly connectedKeys = new Set<string>();
  private state: FeedStatus = 'down';
  private reconnects = 0;
  private lastTickAt: number | null = null;
  private closed = false;

  constructor(private readonly createSocket: SocketFactory = createNodeSocket, private readonly now = Date.now) {}
  supports(symbol: string): boolean {
    return isCachedBinanceUsMarket(symbol) || getMarket(symbol)?.provider === 'binanceus';
  }
  limits() { return { maxSymbols: 50 }; }
  status(): FeedStatus { return this.state; }
  diagnostics() { return { reconnects: this.reconnects, subscribedSymbols: this.desired.size, lastTickAt: this.lastTickAt }; }
  onTick(listener: (tick: Tick) => void) { this.tickListeners.add(listener); return () => this.tickListeners.delete(listener); }
  onKline(listener: KlineListener) { this.klineListeners.add(listener); return () => this.klineListeners.delete(listener); }
  onStatus(listener: (status: FeedStatus) => void) { this.statusListeners.add(listener); return () => this.statusListeners.delete(listener); }

  subscribe(symbols: readonly string[], timeframes: readonly Timeframe[] = ['1m']): void {
    if (this.closed) return;
    for (const symbol of symbols) {
      if (!this.supports(symbol)) continue;
      let selected = this.desired.get(symbol);
      if (!selected) { selected = new Set(); this.desired.set(symbol, selected); }
      for (const timeframe of timeframes) if (INTERVALS.has(timeframe)) selected.add(timeframe);
      void this.prepareSymbol(symbol);
    }
    if (this.connectedKeys.size === 0 && this.desired.size > 0) this.updateStatus('reconnecting');
  }

  unsubscribe(symbols: readonly string[]): void {
    for (const symbol of symbols) {
      this.desired.delete(symbol);
      for (const [key, socket] of this.sockets) if (key.startsWith(`${symbol}|`)) { socket.close(); this.sockets.delete(key); this.connectedKeys.delete(key); this.clearStaleTimer(key); }
    }
    this.updateStatus(this.connectedKeys.size ? 'connected' : 'down');
  }

  async close(): Promise<void> { this.closed = true; for (const socket of this.sockets.values()) socket.close(); this.sockets.clear(); this.connectedKeys.clear(); this.desired.clear(); for (const key of this.staleTimers.keys()) this.clearStaleTimer(key); this.updateStatus('down'); }

  private connect(symbol: string, timeframe: Timeframe): void {
    const key = `${symbol}|${timeframe}`;
    if (this.sockets.has(key)) return;
    const socket = this.createSocket(`${config.binanceUs.streamUrl}/ws/${symbol.toLowerCase()}@kline_${timeframe}`);
    this.sockets.set(key, socket);
    socket.on('open', () => { this.attempts.set(key, 0); this.connectedKeys.add(key); this.armStaleTimer(key, socket); this.updateStatus('connected'); });
    socket.on('message', (raw) => { if (typeof raw === 'string') { this.armStaleTimer(key, socket); this.onMessage(symbol, timeframe, raw); } });
    socket.on('error', () => { socket.close(); this.disconnected(key, socket); });
    socket.on('close', () => this.disconnected(key, socket));
  }

  private async prepareSymbol(symbol: string): Promise<void> {
    try {
      const market = await getBinanceUsMarket(symbol);
      if (!market || this.closed || !this.desired.has(symbol)) return;
      for (const timeframe of this.desired.get(symbol) ?? []) this.connect(symbol, timeframe);
    } catch {
      // REST candle polling remains the chart's fallback while Binance metadata is unavailable.
    }
  }

  private onMessage(symbol: string, timeframe: Timeframe, raw: string): void {
    let message: unknown;
    try { message = JSON.parse(raw); } catch { return; }
    if (!record(message) || !record(message.k)) return;
    const k = message.k;
    if (k.s !== symbol || k.i !== timeframe || typeof k.x !== 'boolean') return;
    const n = (value: unknown) => typeof value === 'string' || typeof value === 'number' ? Number(value) : Number.NaN;
    const openMs = n(k.t), closeMs = n(k.T);
    const candle: Candle = { time: Math.floor(openMs / 1000), closeTime: Math.floor(closeMs / 1000), open: n(k.o), high: n(k.h), low: n(k.l), close: n(k.c), volume: n(k.v),
      quoteVolume: n(k.q), tradeCount: n(k.n), takerBuyBaseVolume: n(k.V), takerBuyQuoteVolume: n(k.Q) };
    if (![candle.time, candle.closeTime, candle.open, candle.high, candle.low, candle.close, candle.volume, candle.quoteVolume, candle.tradeCount, candle.takerBuyBaseVolume, candle.takerBuyQuoteVolume].every(Number.isFinite)
      || candle.open <= 0 || candle.high < Math.max(candle.open, candle.close, candle.low) || candle.low > Math.min(candle.open, candle.close, candle.high) || candle.volume < 0) return;
    const timestamp = this.now();
    if (k.x === true) {
      const closeKey = `${symbol}|${timeframe}`;
      if (this.lastClosed.get(closeKey) === candle.time) return;
      this.lastClosed.set(closeKey, candle.time);
    }
    this.lastTickAt = timestamp;
    const update = { symbol, timeframe, candle, closed: k.x, timestamp };
    for (const listener of this.klineListeners) listener(update);
  }

  private disconnected(key: string, socket: LiveSocket): void {
    if (this.sockets.get(key) !== socket) return;
    this.sockets.delete(key);
    this.connectedKeys.delete(key);
    if (this.closed || !this.desired.size) { this.updateStatus('down'); return; }
    this.clearStaleTimer(key);
    this.reconnects += 1;
    this.updateStatus(this.connectedKeys.size ? 'connected' : 'reconnecting');
    const [symbol, timeframe] = key.split('|') as [string, Timeframe];
    const attempt = this.attempts.get(key) ?? 0;
    this.attempts.set(key, attempt + 1);
    const delay = Math.min(60_000, 1_000 * 2 ** Math.min(attempt, 6));
    setTimeout(() => { if (!this.closed && this.desired.get(symbol)?.has(timeframe)) this.connect(symbol, timeframe); }, delay);
  }

  private armStaleTimer(key: string, socket: LiveSocket): void {
    this.clearStaleTimer(key);
    const timer = setTimeout(() => { if (this.sockets.get(key) === socket) socket.close(); }, Math.max(10_000, config.liveFeed.staleMs * 3));
    this.staleTimers.set(key, timer);
  }

  private clearStaleTimer(key: string): void { const timer = this.staleTimers.get(key); if (timer) clearTimeout(timer); this.staleTimers.delete(key); }

  private updateStatus(status: FeedStatus): void { if (this.state === status) return; this.state = status; for (const listener of this.statusListeners) listener(status); }
}

function record(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null; }
