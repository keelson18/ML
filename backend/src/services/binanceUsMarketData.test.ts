import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchBinanceUsCandles, getBinanceUsMarkets, getBinanceUsMarket, resetBinanceUsMetadataForTests } from './binanceUsMarketData';

afterEach(() => { vi.unstubAllGlobals(); resetBinanceUsMetadataForTests(); });

describe('Binance.US market data adapter', () => {
  it('discovers exact active USD Spot pairs from exchange metadata', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ symbols: [
      { symbol: 'BTCUSD', status: 'TRADING', baseAsset: 'BTC', quoteAsset: 'USD', isSpotTradingAllowed: true },
      { symbol: 'ETHUSD', status: 'TRADING', baseAsset: 'ETH', quoteAsset: 'USD', isSpotTradingAllowed: true },
      { symbol: 'ETHUSDT', status: 'TRADING', baseAsset: 'ETH', quoteAsset: 'USDT', isSpotTradingAllowed: true },
      { symbol: 'OLDUSD', status: 'BREAK', baseAsset: 'OLD', quoteAsset: 'USD', isSpotTradingAllowed: true },
      { symbol: 'NOUSD', status: 'TRADING', baseAsset: 'NO', quoteAsset: 'USD', isSpotTradingAllowed: false },
    ] }), { status: 200 })));
    const markets = await getBinanceUsMarkets();
    expect(markets.map(({ symbol }) => symbol)).toEqual(['BTCUSD', 'ETHUSD']);
    expect(await getBinanceUsMarket('BTCUSDT')).toBeUndefined();
    expect(markets[0]).toMatchObject({ symbol: 'BTCUSD', sourceSymbol: 'BTCUSD', quoteAsset: 'USD', provider: 'binanceus' });
  });

  it('maps actual kline fields, sorts chronologically and resolves duplicate open times deterministically', async () => {
    const row = (openTime: number, close: string) => [openTime, '10', '12', '9', close, '3', openTime + 59_999, '30', 7, '1.5', '15', '0'];
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify([row(120_000, '11'), row(0, '10'), row(120_000, '11.5')]), { status: 200 })));
    const candles = await fetchBinanceUsCandles('BTCUSD', '1m', 10);
    expect(candles.map(({ time }) => time)).toEqual([0, 120]);
    expect(candles[1]).toMatchObject({ open: 10, high: 12, low: 9, close: 11.5, volume: 3, closeTime: 179, quoteVolume: 30, tradeCount: 7, takerBuyBaseVolume: 1.5, takerBuyQuoteVolume: 15 });
  });

  it('rejects unsupported intervals and invalid OHLC', async () => {
    await expect(fetchBinanceUsCandles('BTCUSD', '2h' as never, 2)).rejects.toThrow('does not support timeframe');
    await expect(fetchBinanceUsCandles('BTCUSD', '1m', 0)).rejects.toThrow('limit must be an integer');
    await expect(fetchBinanceUsCandles('BTCUSD', '1m', 1, 200, 100)).rejects.toThrow('time range is invalid');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify([[0, '10', '9', '8', '11', '1', 59_999, '2', 1, '1', '1', '0']]), { status: 200 })));
    await expect(fetchBinanceUsCandles('BTCUSD', '1m', 1)).rejects.toThrow('invalid OHLCV');
  });

  it('rejects negative low prices and fractional trade counts', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify([
      [0, '10', '12', '-1', '11', '1', 59_999, '2', 1, '1', '1', '0'],
    ]), { status: 200 })));
    await expect(fetchBinanceUsCandles('BTCUSD', '1m', 1)).rejects.toThrow('invalid OHLCV');

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify([
      [0, '10', '12', '9', '11', '1', 59_999, '2', 1.5, '1', '1', '0'],
    ]), { status: 200 })));
    await expect(fetchBinanceUsCandles('BTCUSD', '1m', 1)).rejects.toThrow('invalid OHLCV');
  });
});
