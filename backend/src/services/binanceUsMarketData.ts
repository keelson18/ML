import type { Candle, Market, Timeframe } from '../../../src/lib/types';
import { fetchWithTimeout } from '../../../src/lib/providers/request';
import { readJsonSafe } from '../../../shared/http';
import { config } from '../config';
import { clearDiscoveredMarkets, setDiscoveredMarkets } from '../../../src/lib/markets';

export const BINANCE_US_REST = config.binanceUs.restUrl;
export const BINANCE_US_STREAM = config.binanceUs.streamUrl;
export const BINANCE_US_INTERVALS: Partial<Record<Timeframe, string>> = {
  '1m': '1m', '3m': '3m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1h',
  '4h': '4h', '1d': '1d', '1w': '1w', '1M': '1M',
};

export interface BinanceUsSymbol {
  symbol: string;
  status: string;
  baseAsset: string;
  quoteAsset: string;
  isSpotTradingAllowed?: boolean;
  permissionSets?: string[][];
}
interface ExchangeInfo { symbols?: BinanceUsSymbol[] }

let symbolsCache: { expiresAt: number; symbols: BinanceUsSymbol[] } | undefined;
let symbolsRequest: Promise<BinanceUsSymbol[]> | undefined;
let lastError: { message: string; at: number } | null = null;
let lastSuccessfulUpdate: number | null = null;
const SYMBOL_TTL_MS = 5 * 60_000;

export async function getBinanceUsSymbols(now = Date.now()): Promise<BinanceUsSymbol[]> {
  if (symbolsCache && symbolsCache.expiresAt > now) return symbolsCache.symbols;
  if (symbolsRequest) return symbolsRequest;
  symbolsRequest = (async () => {
    try {
      const response = await fetchWithTimeout(`${BINANCE_US_REST}/api/v3/exchangeInfo`);
      const { payload } = await readJsonSafe<ExchangeInfo>(response);
      if (!response.ok) {
        const retryAfter = response.headers.get('retry-after');
        throw Object.assign(new Error(`Binance.US exchange metadata failed (${response.status}).`), {
          status: response.status,
          retryAfter,
        });
      }
      if (!payload || !Array.isArray(payload.symbols)) throw new Error('Binance.US exchange metadata response is invalid.');
      const symbols = payload.symbols.filter((entry) => entry && typeof entry.symbol === 'string'
        && typeof entry.baseAsset === 'string' && typeof entry.quoteAsset === 'string');
      symbolsCache = { symbols, expiresAt: now + SYMBOL_TTL_MS };
      lastSuccessfulUpdate = now;
      lastError = null;
      return symbols;
    } catch (error) {
      lastError = { message: error instanceof Error ? error.message.replace(/https?:\/\/\S+/g, '[upstream URL redacted]') : 'Unknown provider error.', at: now };
      throw error;
    }
  })().finally(() => { symbolsRequest = undefined; });
  return symbolsRequest;
}

export function isEligibleBinanceUsSymbol(entry: BinanceUsSymbol): boolean {
  return entry.status === 'TRADING' && entry.isSpotTradingAllowed === true && entry.quoteAsset === 'USD';
}

export function toBinanceUsMarket(entry: BinanceUsSymbol): Market {
  if (!isEligibleBinanceUsSymbol(entry)) throw new Error(`Binance.US symbol ${entry.symbol} is not an eligible USD Spot market.`);
  return { symbol: entry.symbol, canonicalSymbol: entry.symbol, sourceSymbol: entry.symbol,
    id: `binanceus-${entry.symbol.toLowerCase()}`, baseAsset: entry.baseAsset, quoteAsset: entry.quoteAsset,
    priceCurrency: entry.quoteAsset, marketType: 'crypto', exchange: 'Binance.US', label: `${entry.baseAsset}/${entry.quoteAsset}`,
    provider: 'binanceus', category: 'Spot', instrumentType: 'spot-crypto', isActive: true,
    supportedTimeframes: Object.keys(BINANCE_US_INTERVALS) };
}

export async function getBinanceUsMarkets(): Promise<Market[]> {
  const markets = (await getBinanceUsSymbols()).filter(isEligibleBinanceUsSymbol).map(toBinanceUsMarket);
  setDiscoveredMarkets(markets);
  return markets;
}

export async function getBinanceUsMarket(symbol: string): Promise<Market | undefined> {
  if (!/^[A-Z0-9]{2,18}USD$/.test(symbol)) return undefined;
  return (await getBinanceUsMarkets()).find((market) => market.symbol === symbol);
}

export function isCachedBinanceUsMarket(symbol: string): boolean {
  const entry = symbolsCache?.symbols.find((candidate) => candidate.symbol === symbol);
  return Boolean(entry && isEligibleBinanceUsSymbol(entry));
}

export function resetBinanceUsMetadataForTests(): void {
  symbolsCache = undefined;
  symbolsRequest = undefined;
  lastError = null;
  lastSuccessfulUpdate = null;
  clearDiscoveredMarkets();
}

export async function getBinanceUsDiagnostics() {
  let symbols: BinanceUsSymbol[] = [];
  let discoveryStatus: 'ok' | 'error' = 'ok';
  try {
    symbols = await getBinanceUsSymbols();
    setDiscoveredMarkets(symbols.filter(isEligibleBinanceUsSymbol).map(toBinanceUsMarket));
  } catch { discoveryStatus = 'error'; }
  const btc = symbols.find((entry) => entry.baseAsset === 'BTC' && entry.quoteAsset === 'USD');
  let historicalCandleStatus: 'ok' | 'error' | 'not-tested' = 'not-tested';
  if (btc && isEligibleBinanceUsSymbol(btc)) {
    try { await fetchBinanceUsCandles(btc.symbol, '1m', 1); historicalCandleStatus = 'ok'; }
    catch (error) {
      historicalCandleStatus = 'error';
      lastError = { message: error instanceof Error ? error.message.replace(/https?:\/\/\S+/g, '[upstream URL redacted]') : 'Unknown provider error.', at: Date.now() };
    }
  }
  return { enabled: true, restBaseUrl: BINANCE_US_REST, apiReachability: discoveryStatus,
    symbolDiscovery: discoveryStatus, exactPairAvailability: btc ? isEligibleBinanceUsSymbol(btc) : false,
    exactPairStatus: btc?.status ?? 'NOT_LISTED', historicalCandleStatus, supportedTimeframes: Object.keys(BINANCE_US_INTERVALS),
    lastSuccessfulUpdate, lastError };
}

export async function fetchBinanceUsTicker(symbol: string) {
  const market = await getBinanceUsMarket(symbol);
  if (!market) throw new Error(`Binance.US does not list eligible market ${symbol}.`);
  const paths = ['/api/v3/ticker/price', '/api/v3/ticker/24hr', '/api/v3/ticker/bookTicker'];
  const results = await Promise.all(paths.map(async (path) => {
    const response = await fetchWithTimeout(`${BINANCE_US_REST}${path}?symbol=${encodeURIComponent(symbol)}`);
    const { payload } = await readJsonSafe<Record<string, unknown>>(response);
    if (!response.ok || !payload || payload.symbol !== symbol) throw new Error(`Binance.US ticker request failed (${response.status}).`);
    return payload;
  }));
  const [price, stats, book] = results;
  const decimalFields = [price.price, stats.priceChange, stats.priceChangePercent, stats.lastPrice, stats.highPrice, stats.lowPrice,
    stats.volume, stats.quoteVolume, book.bidPrice, book.bidQty, book.askPrice, book.askQty];
  if (decimalFields.some((value) => typeof value !== 'string' || !Number.isFinite(Number(value)))) throw new Error('Binance.US ticker response contains invalid decimal strings.');
  return { symbol, provider: 'Binance.US' as const, price: price.price as string,
    priceChange: stats.priceChange as string, priceChangePercent: stats.priceChangePercent as string,
    lastPrice: stats.lastPrice as string, highPrice: stats.highPrice as string, lowPrice: stats.lowPrice as string,
    volume: stats.volume as string, quoteVolume: stats.quoteVolume as string,
    bidPrice: book.bidPrice as string, bidQty: book.bidQty as string, askPrice: book.askPrice as string, askQty: book.askQty as string };
}

export async function fetchBinanceUsCandles(symbol: string, timeframe: Timeframe, limit: number, startTimeMs?: number, endTimeMs?: number): Promise<Candle[]> {
  if (!/^[A-Z0-9]{2,20}$/.test(symbol)) throw new Error('Binance.US symbol is invalid.');
  const interval = BINANCE_US_INTERVALS[timeframe];
  if (!interval) throw new Error(`Binance.US does not support timeframe ${timeframe}.`);
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new Error('Binance.US candle limit must be an integer between 1 and 1000.');
  if ((startTimeMs !== undefined && !Number.isFinite(startTimeMs)) || (endTimeMs !== undefined && !Number.isFinite(endTimeMs))
    || (startTimeMs !== undefined && endTimeMs !== undefined && startTimeMs > endTimeMs)) {
    throw new Error('Binance.US candle time range is invalid.');
  }
  const query = new URLSearchParams({ symbol, interval, limit: String(limit) });
  if (startTimeMs !== undefined) query.set('startTime', String(Math.floor(startTimeMs)));
  if (endTimeMs !== undefined) query.set('endTime', String(Math.floor(endTimeMs)));
  const response = await fetchWithTimeout(`${BINANCE_US_REST}/api/v3/klines?${query}`);
  const { payload } = await readJsonSafe<unknown>(response);
  if (!response.ok) {
    const retryAfter = response.headers.get('retry-after');
    if (response.status === 429) throw Object.assign(new Error('Binance.US request was rate limited.'), { status: 429, retryAfter });
    throw Object.assign(new Error(`Binance.US kline request failed (${response.status}).`), { status: response.status, retryAfter });
  }
  if (!Array.isArray(payload)) throw new Error('Binance.US kline response is invalid.');
  const byTime = new Map<number, Candle>();
  for (const row of payload) {
    if (!Array.isArray(row) || row.length < 11) throw new Error('Binance.US returned a malformed kline.');
    const [openTime, open, high, low, close, volume, closeTime, quoteVolume, tradeCount, takerBuyBaseVolume, takerBuyQuoteVolume] = row;
    const nums = [openTime, open, high, low, close, volume, closeTime, quoteVolume, tradeCount, takerBuyBaseVolume, takerBuyQuoteVolume].map(Number);
    if (nums.some((value) => !Number.isFinite(value))) throw new Error('Binance.US returned non-numeric kline values.');
    const [timeMs, o, h, l, c, v, endMs, qv, count, takerBase, takerQuote] = nums as [number, number, number, number, number, number, number, number, number, number, number];
    const candle: Candle = { time: Math.floor(timeMs / 1000), closeTime: Math.floor(endMs / 1000), open: o, high: h, low: l, close: c, volume: v,
      quoteVolume: qv, tradeCount: count, takerBuyBaseVolume: takerBase, takerBuyQuoteVolume: takerQuote };
    if (!Number.isInteger(timeMs) || !Number.isInteger(endMs) || timeMs < 0 || endMs < timeMs
      || !Number.isInteger(count) || count < 0
      || [o, h, l, c].some((price) => price <= 0)
      || h < Math.max(o, c, l) || l > Math.min(o, c, h)
      || [v, qv, takerBase, takerQuote].some((volume) => volume < 0)) {
      throw new Error('Binance.US returned invalid OHLCV values.');
    }
    byTime.set(candle.time, candle);
  }
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}
