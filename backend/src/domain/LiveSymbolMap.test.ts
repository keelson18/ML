import { describe, expect, it } from 'vitest';
import { internalSymbolFromTwelveData, twelveDataSymbol } from './LiveSymbolMap';

// The Twelve Data symbol index follows the active market registry assignments.
describe('live symbol mapping', () => {
  it('maps configured forex and commodities to Twelve Data slash formats', () => {
    expect(twelveDataSymbol('EURUSD')).toBe('EUR/USD');
    expect(twelveDataSymbol('USDJPY')).toBe('USD/JPY');
    expect(twelveDataSymbol('XAUUSD')).toBe('XAU/USD');
    expect(internalSymbolFromTwelveData('EUR/USD')).toBe('EURUSD');
  });

  it('does not index symbols assigned to another provider or unknown symbols', () => {
    expect(twelveDataSymbol('AAPL')).toBeUndefined();
    expect(twelveDataSymbol('SPX500')).toBeUndefined();
    expect(twelveDataSymbol('NOTREAL')).toBeUndefined();
    expect(internalSymbolFromTwelveData('AAPL')).toBeUndefined();
  });

  it('maps only symbols assigned to Twelve Data, including eligible crypto pairs', () => {
    expect(twelveDataSymbol('BTCUSD')).toBe('BTC/USD');
    expect(twelveDataSymbol('BTCUSDT')).toBeUndefined();
  });
});
