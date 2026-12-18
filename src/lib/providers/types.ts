import type { Candle, Timeframe } from '../types';

// Unified data provider interface
export interface DataProvider {
  name: string;
  supportsMarket(marketType: string): boolean;
  fetchKlines(symbol: string, timeframe: Timeframe, limit?: number): Promise<Candle[]>;
  subscribeKlines(
    symbol: string,
    timeframe: Timeframe,
    onCandle: (candle: Candle, closed: boolean) => void,
    // Polling reports the backend's freshness state and source timestamp when available.
    onStatus?: (status: 'connecting' | 'open' | 'polling' | 'closed' | 'reconnecting', detail?: string, marketDataStatus?: 'LIVE' | 'DELAYED' | 'END_OF_DAY' | 'HISTORICAL' | 'MARKET CLOSED' | 'OFFLINE', lastUpdateAt?: number | null) => void,
  ): () => void;
}
