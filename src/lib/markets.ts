import type { Market, MarketType } from './types';
import { isProviderSupportedMarket, marketTypeLabel, paperSettlementEligible, providerSupport, settlementCurrency } from './marketCapabilities';

const discoveredMarkets = new Map<string, Market>();
let binanceDiscoveryCompleted = false;
export function setDiscoveredMarkets(markets: Market[]): void {
  discoveredMarkets.clear();
  binanceDiscoveryCompleted = true;
  const sourceSymbols = new Map<string, string>();
  for (const market of markets) {
    const valid = market.marketType === 'crypto'
      && market.provider === 'binanceus'
      && market.quoteAsset === 'USD'
      && market.isActive
      && /^[A-Z0-9]{2,20}$/.test(market.symbol)
      && /^[A-Z0-9]{2,20}$/.test(market.baseAsset)
      && market.symbol === `${market.baseAsset}${market.quoteAsset}`;
    if (!valid) continue;
    const sourceSymbol = market.sourceSymbol ?? market.symbol;
    if (sourceSymbols.has(sourceSymbol) && sourceSymbols.get(sourceSymbol) !== market.symbol) continue;
    sourceSymbols.set(sourceSymbol, market.symbol);
    const canonicalSymbol = market.canonicalSymbol ?? market.symbol;
    const id = market.id ?? `binanceus-${market.symbol.toLowerCase()}`;
    discoveredMarkets.set(market.symbol, {
      ...market,
      symbol: market.symbol,
      canonicalSymbol,
      sourceSymbol,
      id,
      instrumentType: market.instrumentType ?? 'spot-crypto',
    });
  }
}

export function clearDiscoveredMarkets(): void {
  discoveredMarkets.clear();
  binanceDiscoveryCompleted = false;
}

function currentMarketUniverse(): Market[] {
  const configured = MARKET_UNIVERSE.filter((market) => market.provider !== 'binanceus'
    || !binanceDiscoveryCompleted || discoveredMarkets.has(market.symbol));
  const bySymbol = new Map(configured.map((market) => [market.symbol, market]));
  for (const market of discoveredMarkets.values()) bySymbol.set(market.symbol, market);
  return [...bySymbol.values()];
}

export function getCanonicalMarketUniverse(): Market[] {
  return currentMarketUniverse();
}

// Full market universe — single source of truth for all instruments
export const MARKET_UNIVERSE: Market[] = [
  // ---- Crypto (USD-settled; providers are instrument-specific) ----
  { symbol: 'BTCUSD', canonicalSymbol: 'BTCUSD', sourceSymbol: 'BTCUSD', id: 'crypto-btc-usd', baseAsset: 'BTC', quoteAsset: 'USD', priceCurrency: 'USD', marketType: 'crypto', exchange: 'Binance.US', label: 'BTC/USD', provider: 'binanceus', category: 'Major', isActive: true },
  { symbol: 'ETHUSD', canonicalSymbol: 'ETHUSD', sourceSymbol: 'ETHUSD', id: 'crypto-eth-usd', baseAsset: 'ETH', quoteAsset: 'USD', priceCurrency: 'USD', marketType: 'crypto', exchange: 'Binance.US', label: 'ETH/USD', provider: 'binanceus', category: 'Major', isActive: true },
  { symbol: 'SOLUSD', canonicalSymbol: 'SOLUSD', sourceSymbol: 'SOLUSD', id: 'crypto-sol-usd', baseAsset: 'SOL', quoteAsset: 'USD', priceCurrency: 'USD', marketType: 'crypto', exchange: 'Binance.US', label: 'SOL/USD', provider: 'binanceus', category: 'Major', isActive: true },
  { symbol: 'XRPUSD', canonicalSymbol: 'XRPUSD', sourceSymbol: 'XRPUSD', id: 'crypto-xrp-usd', baseAsset: 'XRP', quoteAsset: 'USD', priceCurrency: 'USD', marketType: 'crypto', exchange: 'Binance.US', label: 'XRP/USD', provider: 'binanceus', category: 'Major', isActive: true },
  { symbol: 'BNBUSD', canonicalSymbol: 'BNBUSD', sourceSymbol: 'BNBUSD', id: 'crypto-bnb-usd', baseAsset: 'BNB', quoteAsset: 'USD', priceCurrency: 'USD', marketType: 'crypto', exchange: 'Binance.US', label: 'BNB/USD', provider: 'binanceus', category: 'Major', isActive: true },
  { symbol: 'ADAUSD', canonicalSymbol: 'ADAUSD', sourceSymbol: 'ADAUSD', id: 'crypto-ada-usd', baseAsset: 'ADA', quoteAsset: 'USD', priceCurrency: 'USD', marketType: 'crypto', exchange: 'Binance.US', label: 'ADA/USD', provider: 'binanceus', category: 'Major', isActive: true },
  { symbol: 'DOGEUSD', canonicalSymbol: 'DOGEUSD', sourceSymbol: 'DOGEUSD', id: 'crypto-doge-usd', baseAsset: 'DOGE', quoteAsset: 'USD', priceCurrency: 'USD', marketType: 'crypto', exchange: 'Binance.US', label: 'DOGE/USD', provider: 'binanceus', category: 'Major', isActive: true },
  { symbol: 'AVAXUSD', canonicalSymbol: 'AVAXUSD', sourceSymbol: 'AVAXUSD', id: 'crypto-avax-usd', baseAsset: 'AVAX', quoteAsset: 'USD', priceCurrency: 'USD', marketType: 'crypto', exchange: 'Binance.US', label: 'AVAX/USD', provider: 'binanceus', category: 'Altcoin', isActive: true },
  { symbol: 'LINKUSD', canonicalSymbol: 'LINKUSD', sourceSymbol: 'LINKUSD', id: 'crypto-link-usd', baseAsset: 'LINK', quoteAsset: 'USD', priceCurrency: 'USD', marketType: 'crypto', exchange: 'Binance.US', label: 'LINK/USD', provider: 'binanceus', category: 'Altcoin', isActive: true },
  { symbol: 'DOTUSD', canonicalSymbol: 'DOTUSD', sourceSymbol: 'DOTUSD', id: 'crypto-dot-usd', baseAsset: 'DOT', quoteAsset: 'USD', priceCurrency: 'USD', marketType: 'crypto', exchange: 'Binance.US', label: 'DOT/USD', provider: 'binanceus', category: 'Altcoin', isActive: true },
  // MATIC was renamed to POL by Polygon; using POL ticker
  { symbol: 'POLUSD', canonicalSymbol: 'POLUSD', sourceSymbol: 'POLUSD', id: 'crypto-pol-usd', baseAsset: 'POL', quoteAsset: 'USD', priceCurrency: 'USD', marketType: 'crypto', exchange: 'Binance.US', label: 'POL/USD', provider: 'binanceus', category: 'Altcoin', isActive: true },
  { symbol: 'LTCUSD', canonicalSymbol: 'LTCUSD', sourceSymbol: 'LTCUSD', id: 'crypto-ltc-usd', baseAsset: 'LTC', quoteAsset: 'USD', priceCurrency: 'USD', marketType: 'crypto', exchange: 'Binance.US', label: 'LTC/USD', provider: 'binanceus', category: 'Altcoin', isActive: true },
  { symbol: 'BCHUSD', canonicalSymbol: 'BCHUSD', sourceSymbol: 'BCHUSD', id: 'crypto-bch-usd', baseAsset: 'BCH', quoteAsset: 'USD', priceCurrency: 'USD', marketType: 'crypto', exchange: 'Binance.US', label: 'BCH/USD', provider: 'binanceus', category: 'Altcoin', isActive: true },
  { symbol: 'XLMUSD', canonicalSymbol: 'XLMUSD', sourceSymbol: 'XLMUSD', id: 'crypto-xlm-usd', baseAsset: 'XLM', quoteAsset: 'USD', priceCurrency: 'USD', marketType: 'crypto', exchange: 'Binance.US', label: 'XLM/USD', provider: 'binanceus', category: 'Altcoin', isActive: true },
  { symbol: 'UNIUSD', canonicalSymbol: 'UNIUSD', sourceSymbol: 'UNIUSD', id: 'crypto-uni-usd', baseAsset: 'UNI', quoteAsset: 'USD', priceCurrency: 'USD', marketType: 'crypto', exchange: 'Binance.US', label: 'UNI/USD', provider: 'binanceus', category: 'Altcoin', isActive: true },
  { symbol: 'ATOMUSD', canonicalSymbol: 'ATOMUSD', sourceSymbol: 'ATOMUSD', id: 'crypto-atom-usd', baseAsset: 'ATOM', quoteAsset: 'USD', priceCurrency: 'USD', marketType: 'crypto', exchange: 'Binance.US', label: 'ATOM/USD', provider: 'binanceus', category: 'Altcoin', isActive: true },
  { symbol: 'ETCUSD', canonicalSymbol: 'ETCUSD', sourceSymbol: 'ETCUSD', id: 'crypto-etc-usd', baseAsset: 'ETC', quoteAsset: 'USD', priceCurrency: 'USD', marketType: 'crypto', exchange: 'Binance.US', label: 'ETC/USD', provider: 'binanceus', category: 'Altcoin', isActive: true },
  { symbol: 'FILUSD', canonicalSymbol: 'FILUSD', sourceSymbol: 'FILUSD', id: 'crypto-fil-usd', baseAsset: 'FIL', quoteAsset: 'USD', priceCurrency: 'USD', marketType: 'crypto', exchange: 'Binance.US', label: 'FIL/USD', provider: 'binanceus', category: 'Altcoin', isActive: true },
  { symbol: 'NEARUSD', canonicalSymbol: 'NEARUSD', sourceSymbol: 'NEARUSD', id: 'crypto-near-usd', baseAsset: 'NEAR', quoteAsset: 'USD', priceCurrency: 'USD', marketType: 'crypto', exchange: 'Binance.US', label: 'NEAR/USD', provider: 'binanceus', category: 'Altcoin', isActive: true },
  { symbol: 'APTUSD', canonicalSymbol: 'APTUSD', sourceSymbol: 'APTUSD', id: 'crypto-apt-usd', baseAsset: 'APT', quoteAsset: 'USD', priceCurrency: 'USD', marketType: 'crypto', exchange: 'Binance.US', label: 'APT/USD', provider: 'binanceus', category: 'Altcoin', isActive: true },

  // ---- Forex Majors ----
  { symbol: 'EURUSD', sourceSymbol: 'EUR/USD', baseAsset: 'EUR', quoteAsset: 'USD', marketType: 'forex', exchange: 'Twelve Data', label: 'EUR/USD', provider: 'twelvedata', category: 'Major', isActive: true },
  { symbol: 'GBPUSD', baseAsset: 'GBP', quoteAsset: 'USD', marketType: 'forex', exchange: 'Twelve Data', label: 'GBP/USD', provider: 'twelvedata', category: 'Major', isActive: true },
  { symbol: 'USDJPY', baseAsset: 'USD', quoteAsset: 'JPY', marketType: 'forex', exchange: 'Twelve Data', label: 'USD/JPY', provider: 'twelvedata', category: 'Major', isActive: true },
  { symbol: 'USDCHF', baseAsset: 'USD', quoteAsset: 'CHF', marketType: 'forex', exchange: 'Twelve Data', label: 'USD/CHF', provider: 'twelvedata', category: 'Major', isActive: true },
  { symbol: 'AUDUSD', baseAsset: 'AUD', quoteAsset: 'USD', marketType: 'forex', exchange: 'Twelve Data', label: 'AUD/USD', provider: 'twelvedata', category: 'Major', isActive: true },
  { symbol: 'NZDUSD', baseAsset: 'NZD', quoteAsset: 'USD', marketType: 'forex', exchange: 'Twelve Data', label: 'NZD/USD', provider: 'twelvedata', category: 'Major', isActive: true },
  { symbol: 'USDCAD', baseAsset: 'USD', quoteAsset: 'CAD', marketType: 'forex', exchange: 'Twelve Data', label: 'USD/CAD', provider: 'twelvedata', category: 'Major', isActive: true },

  // ---- Forex Minors ----
  { symbol: 'EURGBP', baseAsset: 'EUR', quoteAsset: 'GBP', marketType: 'forex', exchange: 'Twelve Data', label: 'EUR/GBP', provider: 'twelvedata', category: 'Minor', isActive: true },
  { symbol: 'EURJPY', baseAsset: 'EUR', quoteAsset: 'JPY', marketType: 'forex', exchange: 'Twelve Data', label: 'EUR/JPY', provider: 'twelvedata', category: 'Minor', isActive: true },
  { symbol: 'GBPJPY', baseAsset: 'GBP', quoteAsset: 'JPY', marketType: 'forex', exchange: 'Twelve Data', label: 'GBP/JPY', provider: 'twelvedata', category: 'Minor', isActive: true },
  { symbol: 'AUDJPY', baseAsset: 'AUD', quoteAsset: 'JPY', marketType: 'forex', exchange: 'Twelve Data', label: 'AUD/JPY', provider: 'twelvedata', category: 'Minor', isActive: true },
  { symbol: 'CHFJPY', baseAsset: 'CHF', quoteAsset: 'JPY', marketType: 'forex', exchange: 'Twelve Data', label: 'CHF/JPY', provider: 'twelvedata', category: 'Minor', isActive: true },
  { symbol: 'EURAUD', baseAsset: 'EUR', quoteAsset: 'AUD', marketType: 'forex', exchange: 'Twelve Data', label: 'EUR/AUD', provider: 'twelvedata', category: 'Minor', isActive: true },
  { symbol: 'EURCHF', baseAsset: 'EUR', quoteAsset: 'CHF', marketType: 'forex', exchange: 'Twelve Data', label: 'EUR/CHF', provider: 'twelvedata', category: 'Minor', isActive: true },
  { symbol: 'GBPCHF', baseAsset: 'GBP', quoteAsset: 'CHF', marketType: 'forex', exchange: 'Twelve Data', label: 'GBP/CHF', provider: 'twelvedata', category: 'Minor', isActive: true },
  { symbol: 'AUDCAD', baseAsset: 'AUD', quoteAsset: 'CAD', marketType: 'forex', exchange: 'Twelve Data', label: 'AUD/CAD', provider: 'twelvedata', category: 'Minor', isActive: true },
  { symbol: 'NZDCAD', baseAsset: 'NZD', quoteAsset: 'CAD', marketType: 'forex', exchange: 'Twelve Data', label: 'NZD/CAD', provider: 'twelvedata', category: 'Minor', isActive: true },
  { symbol: 'CADJPY', baseAsset: 'CAD', quoteAsset: 'JPY', marketType: 'forex', exchange: 'Twelve Data', label: 'CAD/JPY', provider: 'twelvedata', category: 'Minor', isActive: true },

  // ---- Commodities ----
  { symbol: 'XAUUSD', sourceSymbol: 'XAU/USD', baseAsset: 'XAU', quoteAsset: 'USD', marketType: 'commodity', exchange: 'Twelve Data', label: 'Gold (XAU/USD)', provider: 'twelvedata', category: 'Precious Metals', isActive: true },
  { symbol: 'XAGUSD', baseAsset: 'XAG', quoteAsset: 'USD', marketType: 'commodity', exchange: 'Twelve Data', label: 'Silver (XAG/USD)', provider: 'twelvedata', category: 'Precious Metals', isActive: true },
  { symbol: 'XPTUSD', baseAsset: 'XPT', quoteAsset: 'USD', marketType: 'commodity', exchange: 'Twelve Data', label: 'Platinum (XPT/USD)', provider: 'twelvedata', category: 'Precious Metals', isActive: true },
  { symbol: 'XPDUSD', baseAsset: 'XPD', quoteAsset: 'USD', marketType: 'commodity', exchange: 'Twelve Data', label: 'Palladium (XPD/USD)', provider: 'twelvedata', category: 'Precious Metals', isActive: true },
  { symbol: 'USOIL', sourceSymbol: 'WTI/USD', baseAsset: 'USOIL', quoteAsset: 'USD', marketType: 'commodity', exchange: 'Twelve Data', label: 'Crude Oil (USOIL)', provider: 'twelvedata', category: 'Energy', isActive: true },
  { symbol: 'UKOIL', sourceSymbol: 'BRENT/USD', baseAsset: 'UKOIL', quoteAsset: 'USD', marketType: 'commodity', exchange: 'Twelve Data', label: 'Brent Oil (UKOIL)', provider: 'twelvedata', category: 'Energy', isActive: true },
  { symbol: 'NATGAS', sourceSymbol: 'NATGAS/USD', baseAsset: 'NATGAS', quoteAsset: 'USD', marketType: 'commodity', exchange: 'Twelve Data', label: 'Natural Gas', provider: 'twelvedata', category: 'Energy', isActive: true },
  { symbol: 'XCUUSD', baseAsset: 'XCU', quoteAsset: 'USD', marketType: 'commodity', exchange: 'Twelve Data', label: 'Copper', provider: 'twelvedata', category: 'Metals', isActive: true },

  // ---- Indices ----
  { symbol: 'SPX500', canonicalSymbol: 'SPX500', sourceSymbol: 'I:SPX', baseAsset: 'SPX', quoteAsset: 'USD', marketType: 'index', exchange: 'Massive', label: 'S&P 500', provider: 'massive', category: 'US Indices', isActive: true },
  { symbol: 'NAS100', canonicalSymbol: 'NAS100', sourceSymbol: 'I:NDX', baseAsset: 'NAS', quoteAsset: 'USD', marketType: 'index', exchange: 'Massive', label: 'NASDAQ 100', provider: 'massive', category: 'US Indices', isActive: true },
  { symbol: 'US30', canonicalSymbol: 'US30', sourceSymbol: 'I:DJI', baseAsset: 'US30', quoteAsset: 'USD', marketType: 'index', exchange: 'Massive', label: 'Dow Jones', provider: 'massive', category: 'US Indices', isActive: true },
  { symbol: 'UK100', canonicalSymbol: 'UK100', sourceSymbol: 'I:UKX', baseAsset: 'UK100', quoteAsset: 'GBP', marketType: 'index', exchange: 'Massive', label: 'FTSE 100', provider: 'massive', category: 'European Indices', isActive: true },
  { symbol: 'GER40', canonicalSymbol: 'GER40', sourceSymbol: 'I:DAX', baseAsset: 'GER40', quoteAsset: 'EUR', marketType: 'index', exchange: 'Massive', label: 'DAX 40', provider: 'massive', category: 'European Indices', isActive: true },
  { symbol: 'FRA40', canonicalSymbol: 'FRA40', sourceSymbol: 'I:PX1', baseAsset: 'FRA40', quoteAsset: 'EUR', marketType: 'index', exchange: 'Massive', label: 'CAC 40', provider: 'massive', category: 'European Indices', isActive: true },
  // No shared candle adapter exists for these venues, so they stay discoverable but are reported
  // as unsupported rather than advertising a provider the application cannot serve.
  { symbol: 'JP225', baseAsset: 'JP225', quoteAsset: 'JPY', marketType: 'index', exchange: 'OANDA', label: 'Nikkei 225', provider: 'unsupported', providerNote: 'No market-data adapter is configured for OANDA instruments.', category: 'Asian Indices', isActive: true },
  { symbol: 'HK50', baseAsset: 'HK50', quoteAsset: 'HKD', marketType: 'index', exchange: 'OANDA', label: 'Hang Seng', provider: 'unsupported', providerNote: 'No market-data adapter is configured for OANDA instruments.', category: 'Asian Indices', isActive: true },
  { symbol: 'AUS200', baseAsset: 'AUS200', quoteAsset: 'AUD', marketType: 'index', exchange: 'OANDA', label: 'ASX 200', provider: 'unsupported', providerNote: 'No market-data adapter is configured for OANDA instruments.', category: 'Pacific Indices', isActive: true },

  // ---- Stocks ----
  { symbol: 'AAPL', baseAsset: 'AAPL', quoteAsset: 'USD', marketType: 'stock', exchange: 'NASDAQ', label: 'Apple Inc.', provider: 'massive', category: 'Technology', sector: 'Consumer Electronics', isActive: true },
  { symbol: 'MSFT', baseAsset: 'MSFT', quoteAsset: 'USD', marketType: 'stock', exchange: 'NASDAQ', label: 'Microsoft Corp.', provider: 'massive', category: 'Technology', sector: 'Software', isActive: true },
  { symbol: 'GOOGL', baseAsset: 'GOOGL', quoteAsset: 'USD', marketType: 'stock', exchange: 'NASDAQ', label: 'Alphabet Inc.', provider: 'massive', category: 'Technology', sector: 'Internet Services', isActive: true },
  { symbol: 'AMZN', baseAsset: 'AMZN', quoteAsset: 'USD', marketType: 'stock', exchange: 'NASDAQ', label: 'Amazon.com Inc.', provider: 'massive', category: 'Technology', sector: 'E-Commerce', isActive: true },
  { symbol: 'TSLA', baseAsset: 'TSLA', quoteAsset: 'USD', marketType: 'stock', exchange: 'NASDAQ', label: 'Tesla Inc.', provider: 'massive', category: 'Automotive', sector: 'Electric Vehicles', isActive: true },
  { symbol: 'META', baseAsset: 'META', quoteAsset: 'USD', marketType: 'stock', exchange: 'NASDAQ', label: 'Meta Platforms Inc.', provider: 'massive', category: 'Technology', sector: 'Social Media', isActive: true },
  { symbol: 'NVDA', baseAsset: 'NVDA', quoteAsset: 'USD', marketType: 'stock', exchange: 'NASDAQ', label: 'NVIDIA Corp.', provider: 'massive', category: 'Technology', sector: 'Semiconductors', isActive: true },
  { symbol: 'JPM', baseAsset: 'JPM', quoteAsset: 'USD', marketType: 'stock', exchange: 'NYSE', label: 'JPMorgan Chase', provider: 'massive', category: 'Financial', sector: 'Banking', isActive: true },
  { symbol: 'V', baseAsset: 'V', quoteAsset: 'USD', marketType: 'stock', exchange: 'NYSE', label: 'Visa Inc.', provider: 'massive', category: 'Financial', sector: 'Payment Services', isActive: true },
  { symbol: 'JNJ', baseAsset: 'JNJ', quoteAsset: 'USD', marketType: 'stock', exchange: 'NYSE', label: 'Johnson & Johnson', provider: 'massive', category: 'Healthcare', sector: 'Pharmaceuticals', isActive: true },
  { symbol: 'WMT', baseAsset: 'WMT', quoteAsset: 'USD', marketType: 'stock', exchange: 'NYSE', label: 'Walmart Inc.', provider: 'massive', category: 'Consumer', sector: 'Retail', isActive: true },
  { symbol: 'PG', baseAsset: 'PG', quoteAsset: 'USD', marketType: 'stock', exchange: 'NYSE', label: 'Procter & Gamble', provider: 'massive', category: 'Consumer', sector: 'Household Products', isActive: true },
  { symbol: 'MA', baseAsset: 'MA', quoteAsset: 'USD', marketType: 'stock', exchange: 'NYSE', label: 'Mastercard Inc.', provider: 'massive', category: 'Financial', sector: 'Payment Services', isActive: true },
  { symbol: 'UNH', baseAsset: 'UNH', quoteAsset: 'USD', marketType: 'stock', exchange: 'NYSE', label: 'UnitedHealth Group', provider: 'massive', category: 'Healthcare', sector: 'Health Insurance', isActive: true },
  { symbol: 'HD', baseAsset: 'HD', quoteAsset: 'USD', marketType: 'stock', exchange: 'NYSE', label: 'Home Depot Inc.', provider: 'massive', category: 'Consumer', sector: 'Home Improvement', isActive: true },
  { symbol: 'DIS', baseAsset: 'DIS', quoteAsset: 'USD', marketType: 'stock', exchange: 'NYSE', label: 'Walt Disney Co.', provider: 'massive', category: 'Entertainment', sector: 'Media', isActive: true },
  { symbol: 'NFLX', baseAsset: 'NFLX', quoteAsset: 'USD', marketType: 'stock', exchange: 'NASDAQ', label: 'Netflix Inc.', provider: 'massive', category: 'Technology', sector: 'Streaming', isActive: true },
  { symbol: 'ADBE', baseAsset: 'ADBE', quoteAsset: 'USD', marketType: 'stock', exchange: 'NASDAQ', label: 'Adobe Inc.', provider: 'massive', category: 'Technology', sector: 'Software', isActive: true },
  { symbol: 'CRM', baseAsset: 'CRM', quoteAsset: 'USD', marketType: 'stock', exchange: 'NYSE', label: 'Salesforce Inc.', provider: 'massive', category: 'Technology', sector: 'Enterprise Software', isActive: true },
  { symbol: 'INTC', baseAsset: 'INTC', quoteAsset: 'USD', marketType: 'stock', exchange: 'NASDAQ', label: 'Intel Corp.', provider: 'massive', category: 'Technology', sector: 'Semiconductors', isActive: true },
];

export type MarketAvailabilityStatus = 'verified' | 'partially_verified' | 'unverified' | 'unavailable' | 'stale' | 'error';
export interface MarketAvailabilityRecord { symbol: string; status: MarketAvailabilityStatus; checkedAt: number | null }
const marketAvailability = new Map<string, MarketAvailabilityRecord>();
let marketAvailabilityRevision = 0;

export function setMarketAvailability(records: MarketAvailabilityRecord[]): void {
  for (const record of records) {
    if (getMarket(record.symbol)) {
      marketAvailability.set(record.symbol, record);
      marketAvailabilityRevision += 1;
    }
  }
}

export function getMarketAvailability(symbol: string): MarketAvailabilityRecord {
  return marketAvailability.get(symbol) ?? { symbol, status: 'unverified', checkedAt: null };
}

export function getMarketAvailabilityRevision(): number {
  return marketAvailabilityRevision;
}

// All five asset classes are part of the product universe. An instrument is only actionable when
// its provider adapter and symbol mapping exist; availability never removes it from discovery.
export const ALL_MARKET_TYPES: readonly MarketType[] = ['crypto', 'commodity', 'forex', 'index', 'stock'];

export const SUPPORTED_PRODUCT_MARKET_TYPES: readonly MarketType[] = ALL_MARKET_TYPES;

export function isSupportedProductMarket(market: Market): boolean {
  return market.isActive && isProviderSupportedMarket(market);
}

export function getSupportedProductMarkets(): Market[] {
  return currentMarketUniverse().filter(isSupportedProductMarket);
}

export function getProviderSupportedMarkets(): Market[] {
  return getSupportedProductMarkets();
}

export function getPaperTradableMarkets(): Market[] {
  return currentMarketUniverse().filter((market) => market.isActive && paperSettlementEligible(market));
}

export function getDiscoverableMarkets(): Market[] {
  return currentMarketUniverse().filter((market) => market.isActive);
}

export function getMarketProviderSupport(symbol: string) {
  const market = getMarket(symbol);
  return market ? providerSupport(market) : { supported: false, provider: null, sourceSymbol: null, reason: `Unknown instrument ${symbol}.` };
}

export function getMarketSettlementCurrency(symbol: string): string | null {
  const market = getMarket(symbol);
  return market ? settlementCurrency(market) : null;
}

export function getDefaultMarketSymbol(): string {
  return currentMarketUniverse().find((market) => market.isActive)?.symbol ?? '';
}

// Instruments the analysis and trading surfaces may operate on: active, provider-mapped markets
// of any asset class. Availability is reported separately and is not an access gate.
export function getTrackedMarkets(): Market[] {
  return currentMarketUniverse().filter((market) => market.isActive && isProviderSupportedMarket(market));
}

// Lookup helpers
export function getMarketsByType(type: MarketType): Market[] {
  const markets = currentMarketUniverse();
  return markets.filter((market) => market.marketType === type && market.isActive
    && isProviderSupportedMarket(market)
    && getMarketAvailability(market.symbol).status !== 'unavailable');
}

export function getMarket(symbol: string): Market | undefined {
  const discovered = discoveredMarkets.get(symbol);
  if (discovered) return discovered;
  const configured = MARKET_UNIVERSE.find((market) => market.symbol === symbol);
  if (configured?.provider === 'binanceus' && binanceDiscoveryCompleted) return undefined;
  return configured;
}

export function getCanonicalMarket(symbol: string): Market | undefined {
  return getMarket(symbol);
}

export function formatMarketPrice(symbol: string, price: number | null | undefined, maximumFractionDigits = 2): string {
  if (price == null) return '--';
  const currency = getMarket(symbol)?.priceCurrency ?? getMarket(symbol)?.quoteAsset;
  const formattedPrice = price.toLocaleString(undefined, { maximumFractionDigits });
  return currency === 'USD' ? `$${formattedPrice}` : `${formattedPrice} ${currency ?? ''}`.trim();
}

export function getMarketTypeLabel(type: MarketType): string {
  return marketTypeLabel(type);
}

export function getMarketsByProvider(provider: string): Market[] {
  return currentMarketUniverse().filter((market) => market.provider === provider && market.isActive);
}

// Group markets by type for UI selectors
export function getMarketsGrouped(): Record<MarketType, Market[]> {
  return {
    crypto: getMarketsByType('crypto'),
    forex: getMarketsByType('forex'),
    commodity: getMarketsByType('commodity'),
    index: getMarketsByType('index'),
    stock: getMarketsByType('stock'),
  };
}
