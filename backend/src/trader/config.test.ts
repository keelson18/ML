// Covers trader configuration defaults, environment overrides, and invalid values.
import { describe, expect, it } from 'vitest';
import { parseTraderConfig, resolveExecutionCostRates, resolveSpreadRate } from './config';

describe('trader configuration', () => {
  it('parses the recommended trader defaults', () => {
    const config = parseTraderConfig({});
    expect(config).toMatchObject({
      TRADER_STARTING_EQUITY: 100_000,
      RISK_PER_TRADE_PCT: 0.5,
      MAX_PORTFOLIO_HEAT_PCT: 2,
      MIN_RR: 2,
      HTF_TIMEFRAMES: ['4h', '1d'],
      SETUP_TIMEFRAME: '1h',
      TRIGGER_TIMEFRAMES: ['15m', '1h'],
      MGMT_TIMEFRAME: '5m',
      SETUP_EXPIRY_BARS: 3,
      ALLOWED_GRADES: ['A', 'B'],
      ALLOWED_SETUP_TYPES: ['trend-pullback'],
      PROMOTED_SETUP_TYPES: [],
      STALE_DATA_BLOCKS_ENTRIES: true,
    });
  });

  it('keeps autopilot symbol caps out of environment config so the database is the single cap source', () => {
    const parsed = parseTraderConfig({ AUTOPILOT_MAX_SYMBOLS_PER_USER: '99' });
    expect(parsed).not.toHaveProperty('AUTOPILOT_MAX_SYMBOLS_PER_USER');
  });

  it('only accepts promoted setup names from the configured setup registry', () => {
    expect(parseTraderConfig({ PROMOTED_SETUP_TYPES: 'trend-pullback' }).PROMOTED_SETUP_TYPES).toEqual(['trend-pullback']);
    expect(() => parseTraderConfig({ PROMOTED_SETUP_TYPES: 'unregistered-setup' })).toThrow('PROMOTED_SETUP_TYPES has an invalid trader configuration value.');
  });

  it('accepts valid environment overrides and rejects unsafe bounds', () => {
    expect(parseTraderConfig({ TRADER_STARTING_EQUITY: '50000', ALLOWED_GRADES: 'A', STALE_DATA_BLOCKS_ENTRIES: 'false' }))
      .toMatchObject({ TRADER_STARTING_EQUITY: 50_000, ALLOWED_GRADES: ['A'], STALE_DATA_BLOCKS_ENTRIES: false });
    expect(() => parseTraderConfig({ RISK_PER_TRADE_PCT: '0' })).toThrow('RISK_PER_TRADE_PCT has an invalid trader configuration value.');
    expect(() => parseTraderConfig({ HTF_TIMEFRAMES: '2m' })).toThrow('HTF_TIMEFRAMES has an invalid trader configuration value.');
    expect(() => parseTraderConfig({ TRIGGER_TIMEFRAMES: '1h,15m' })).toThrow('TRIGGER_TIMEFRAMES has an invalid trader configuration value.');
  });

  it('requires explicit valid per-symbol spread entries and fails closed by default', () => {
    expect(parseTraderConfig({}).SPREAD_RATES_JSON).toEqual({});
    expect(parseTraderConfig({ SPREAD_RATES_JSON: '' }).SPREAD_RATES_JSON).toEqual({});
    expect(parseTraderConfig({ SPREAD_RATES_JSON: '   ' }).SPREAD_RATES_JSON).toEqual({});
    expect(parseTraderConfig({ SPREAD_RATES_JSON: '  {"BTCUSD":0.0005,"EURUSD":0.0001}  ' }).SPREAD_RATES_JSON)
      .toEqual({ BTCUSD: 0.0005, EURUSD: 0.0001 });
    expect(() => parseTraderConfig({ SPREAD_RATES_JSON: '{invalid' })).toThrow('SPREAD_RATES_JSON has an invalid trader configuration value.');
    expect(() => parseTraderConfig({ SPREAD_RATES_JSON: '{"BTCUSD":-0.1}' })).toThrow('SPREAD_RATES_JSON has an invalid trader configuration value.');
    expect(() => parseTraderConfig({ SPREAD_RATES_JSON: '[]' })).toThrow('SPREAD_RATES_JSON has an invalid trader configuration value.');
    expect(() => parseTraderConfig({ SPREAD_RATES_JSON: '{"BTCUSD":"0.0005"}' })).toThrow('SPREAD_RATES_JSON has an invalid trader configuration value.');
  });

  it('accepts absolute spread values in quote-price units, including short stock tickers', () => {
    const parsed = parseTraderConfig({
      SPREAD_VALUES_JSON: '{"BTCUSD":20,"EURUSD":0.00008,"USDJPY":0.01,"XAUUSD":0.2,"NAS100":1.5,"V":0.05,"MA":0.06,"PG":0.05}',
    });
    expect(parsed.SPREAD_VALUES_JSON).toEqual({
      BTCUSD: 20, EURUSD: 0.00008, USDJPY: 0.01, XAUUSD: 0.2, NAS100: 1.5, V: 0.05, MA: 0.06, PG: 0.05,
    });
    expect(parsed.SPREAD_RATES_JSON).toEqual({});
  });

  it('parses per-symbol fee and slippage rates as per-side fractions', () => {
    const parsed = parseTraderConfig({
      FEE_RATE: '0.001', SLIPPAGE_RATE: '0.0005',
      FEE_RATES_JSON: '{"BTCUSD":0.0004,"EURUSD":0.00002}',
      SLIPPAGE_RATES_JSON: '{"BTCUSD":0.0001,"AAPL":0.00003}',
    });
    expect(parsed.FEE_RATES_JSON).toEqual({ BTCUSD: 0.0004, EURUSD: 0.00002 });
    expect(parsed.SLIPPAGE_RATES_JSON).toEqual({ BTCUSD: 0.0001, AAPL: 0.00003 });
    expect(parsed.FEE_RATE).toBe(0.001);
    expect(parsed.SLIPPAGE_RATE).toBe(0.0005);
  });

  it('resolves per-symbol fee and slippage overrides with global fallbacks', () => {
    const config = parseTraderConfig({
      FEE_RATE: '0.001', SLIPPAGE_RATE: '0.0005',
      FEE_RATES_JSON: '{"BTCUSD":0.0004}',
      SLIPPAGE_RATES_JSON: '{"BTCUSD":0.0001,"EURUSD":0.00002}',
    });
    expect(resolveExecutionCostRates('BTCUSD', config)).toEqual({ feeRatePerSide: 0.0004, slippageRatePerSide: 0.0001 });
    expect(resolveExecutionCostRates('EURUSD', config)).toEqual({ feeRatePerSide: 0.001, slippageRatePerSide: 0.00002 });
    expect(resolveExecutionCostRates('XAUUSD', config)).toEqual({ feeRatePerSide: 0.001, slippageRatePerSide: 0.0005 });
  });

  it('rejects malformed or out-of-range per-symbol cost rates', () => {
    expect(() => parseTraderConfig({ FEE_RATES_JSON: '{bad' })).toThrow('FEE_RATES_JSON has an invalid trader configuration value.');
    expect(() => parseTraderConfig({ FEE_RATES_JSON: '{"BTCUSD":-0.01}' })).toThrow('FEE_RATES_JSON has an invalid trader configuration value.');
    expect(() => parseTraderConfig({ SLIPPAGE_RATES_JSON: '{"BTCUSD":1.1}' })).toThrow('SLIPPAGE_RATES_JSON has an invalid trader configuration value.');
    expect(() => parseTraderConfig({ SLIPPAGE_RATES_JSON: '[]' })).toThrow('SLIPPAGE_RATES_JSON has an invalid trader configuration value.');
  });

  it('resolves absolute full spreads using the execution reference price and legacy fractions directly', () => {
    const config = parseTraderConfig({
      SPREAD_VALUES_JSON: '{"BTCUSD":20,"XAUUSD":0.2}',
      SPREAD_RATES_JSON: '{"EURUSD":0.0001}',
    });
    expect(resolveSpreadRate('BTCUSD', 100_000, config).spreadRate).toBeCloseTo(0.0002);
    expect(resolveSpreadRate('XAUUSD', 2_000, config).spreadRate).toBeCloseTo(0.0001);
    expect(resolveSpreadRate('EURUSD', 1.08, config).spreadRate).toBe(0.0001);
    expect(resolveSpreadRate('UNKNOWN', 100, config)).toEqual({ spreadRate: 0, configured: false });
    expect(resolveSpreadRate('BTCUSD', 100_000, config).configured).toBe(true);
    expect(() => resolveSpreadRate('BTCUSD', 0, config)).toThrow('positive verified reference price');
    expect(() => resolveSpreadRate('BTCUSD', Number.NaN, config)).toThrow('positive verified reference price');
  });

  it('rejects invalid absolute spreads and conflicting units for the same symbol', () => {
    expect(() => parseTraderConfig({ SPREAD_VALUES_JSON: '{"BTCUSD":-1}' })).toThrow('SPREAD_VALUES_JSON has an invalid trader configuration value.');
    expect(() => parseTraderConfig({ SPREAD_VALUES_JSON: '{"BTCUSD":"20"}' })).toThrow('SPREAD_VALUES_JSON has an invalid trader configuration value.');
    expect(() => parseTraderConfig({ SPREAD_RATES_JSON: '{"BTCUSD":0.0005}', SPREAD_VALUES_JSON: '{"BTCUSD":20}' }))
      .toThrow('trader configuration has an invalid trader configuration value.');
  });
});
