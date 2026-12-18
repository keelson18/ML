import type { Candle, MarketDataProvider, Timeframe } from '../types';
import { fetchCanonicalMarketData } from '../backend-api';
import { getNewlyClosedCandles } from './polling';
import { subscribeStreamCandles, supportsStreamTimeframe } from './stream-client';
import type { DataProvider } from './types';

const POLL_INTERVALS: Record<MarketDataProvider, number> = {
  massive: 30_000,
  twelvedata: 30_000,
  binanceus: 30_000,
};
const STREAM_RECONCILIATION_INTERVAL_MS = 5 * 60_000;

export function marketDataPollingIntervalMs(provider: MarketDataProvider, streamLive: boolean): number {
  return streamLive ? STREAM_RECONCILIATION_INTERVAL_MS : POLL_INTERVALS[provider];
}

// Emit the forming bar again only when its timestamp or OHLCV values changed.
export function shouldEmitLatestCandle(lastSeenTime: number | undefined, latestTime: number | undefined, lastCandle?: Candle, latestCandle?: Candle): boolean {
  if (latestTime === undefined) return false;
  if (lastSeenTime === undefined || latestTime > lastSeenTime) return true;
  if (!lastCandle || !latestCandle || latestTime !== lastSeenTime) return false;
  return lastCandle.open !== latestCandle.open
    || lastCandle.high !== latestCandle.high
    || lastCandle.low !== latestCandle.low
    || lastCandle.close !== latestCandle.close
    || lastCandle.volume !== latestCandle.volume;
}

// This callback boundary always marks the newest provider candle as forming.
export function emitLatestCandle(
  lastSeenTime: number | undefined,
  lastCandle: Candle | undefined,
  latest: Candle,
  onCandle: (candle: Candle, closed: boolean) => void,
): Candle | undefined {
  if (!shouldEmitLatestCandle(lastSeenTime, latest.time, lastCandle, latest)) return lastCandle;
  onCandle(latest, false);
  return latest;
}

export function createDataProvider(provider: MarketDataProvider | null): DataProvider {
  return {
    name: provider ?? 'unconfigured',
    supportsMarket: () => provider !== null,

    async fetchKlines(symbol: string, timeframe: Timeframe, limit = 1000): Promise<Candle[]> {
      if (!provider) throw new Error(`No market data provider is configured for ${symbol}.`);
      return (await fetchCanonicalMarketData(symbol, timeframe, limit)).candles;
    },

    subscribeKlines(symbol, timeframe, onCandle, onStatus) {
      if (!provider) {
        onStatus?.('closed', `No market data provider is configured for ${symbol}.`);
        return () => {};
      }
      let stopped = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let lastSeenTime: number | undefined;
      let lastEmittedLatest: Candle | undefined;
      let streamLive = false;
      const interval = provider ? POLL_INTERVALS[provider] : 30_000;
      const unsubscribeStream = supportsStreamTimeframe(timeframe, provider ?? undefined)
        ? subscribeStreamCandles(symbol, timeframe, provider ?? undefined, (candle, closed) => {
          if (!stopped) onCandle(candle, closed);
        }, (mode) => {
          streamLive = mode === 'stream';
          if (!stopped) onStatus?.(streamLive ? 'open' : 'polling', streamLive ? 'live stream' : undefined);
        })
        : () => {};

      const poll = async () => {
        if (stopped) return;
        if (!streamLive) onStatus?.('connecting');
        try {
          // Keep polling active as a fallback and forward the backend's freshness state with each fetch.
          const series = await fetchCanonicalMarketData(symbol, timeframe, 5);
          const candles = series.candles;
          if (stopped) return;
          const latest = candles.at(-1);
          if (!latest) throw new Error(`No market data returned for ${symbol}.`);
          // Close the last observed candle and any missed candles before emitting the forming latest candle.
          for (const candle of getNewlyClosedCandles(candles, lastSeenTime)) onCandle(candle, true);
          // Forming candles stay explicitly unclosed so signal consumers can filter them out.
          lastEmittedLatest = emitLatestCandle(lastSeenTime, lastEmittedLatest, latest, onCandle);
          lastSeenTime = latest.time;
          onStatus?.(streamLive ? 'open' : 'polling', `${provider ?? 'market'} data via backend polling`, series.marketDataStatus, series.lastUpdateAt);
        } catch (error) {
          if (!stopped) onStatus?.('reconnecting', error instanceof Error ? error.message : 'Market data polling failed.');
        } finally {
          if (!stopped) timer = setTimeout(() => void poll(), provider ? marketDataPollingIntervalMs(provider, streamLive) : interval);
        }
      };

      onStatus?.('connecting');
      void poll();
      return () => {
        stopped = true;
        if (timer) clearTimeout(timer);
        unsubscribeStream();
        onStatus?.('closed');
      };
    },
  };
}
