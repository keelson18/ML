import { describe, expect, it } from 'vitest';
import type { Candle } from '../../../src/lib/types';
import { analyze, resolveBidAskSpreadRate, resolveSymbolExecutionCosts, resolveSymbolSpreadRate } from './decisionService';

const candles: Candle[] = Array.from({ length: 240 }, (_, index) => {
  const close = 100 + index * 0.4;
  return { time: Math.floor(Date.now() / 3_600_000) * 3_600 - (240 - index) * 3_600,
    open: close - 0.1, high: close + 0.3, low: close - 0.3, close, volume: 1_000 };
});

describe('symbol spread conversion', () => {
  it('converts an absolute quote-price spread into a fraction of the current price', () => {
    expect(resolveSymbolSpreadRate({ absoluteSpread: 20, referencePrice: 100_000 })).toBeCloseTo(0.0002, 10);
    expect(resolveSymbolSpreadRate({ absoluteSpread: 0.00008, referencePrice: 1.08 })).toBeCloseTo(0.000074074074, 10);
    expect(resolveSymbolSpreadRate({ absoluteSpread: 0.01, referencePrice: 150 })).toBeCloseTo(0.000066666667, 10);
  });

  it('derives the full round-trip spread from a validated live bid/ask quote', () => {
    expect(resolveBidAskSpreadRate('99.9', '100.1')).toBeCloseTo(0.002, 10);
    expect(resolveBidAskSpreadRate('100', '100')).toBe(0);
    expect(resolveBidAskSpreadRate('0', '100')).toBeUndefined();
    expect(resolveBidAskSpreadRate('101', '100')).toBeUndefined();
    expect(resolveBidAskSpreadRate('not-a-price', '100')).toBeUndefined();
  });

  it('preserves legacy fractional spreads and fails closed on invalid absolute reference prices', () => {
    expect(resolveSymbolSpreadRate({ fractionalSpread: 0.0005, referencePrice: 100 })).toBe(0.0005);
    expect(resolveSymbolSpreadRate({ absoluteSpread: 0.2, referencePrice: 0 })).toBeUndefined();
    expect(resolveSymbolSpreadRate({ absoluteSpread: -1, referencePrice: 100 })).toBeUndefined();
    expect(resolveSymbolSpreadRate({})).toBeUndefined();
  });
});

describe('per-symbol execution cost resolution', () => {
  const defaults = { defaultFeeRatePerSide: 0.001, defaultSlippageRatePerSide: 0.0005 };

  it('uses per-symbol fee and slippage overrides independently, with global fallback for missing symbols', () => {
    expect(resolveSymbolExecutionCosts({
      symbol: 'BTCUSD', spreadRateRoundTrip: 0.0002,
      feeRates: { BTCUSD: 0.0004 }, slippageRates: { BTCUSD: 0.0001 }, ...defaults,
    })).toEqual({ feeRatePerSide: 0.0004, spreadRateRoundTrip: 0.0002, slippageRatePerSide: 0.0001 });
    expect(resolveSymbolExecutionCosts({
      symbol: 'EURUSD', spreadRateRoundTrip: 0.00008,
      feeRates: {}, slippageRates: { EURUSD: 0.00002 }, ...defaults,
    })).toEqual({ feeRatePerSide: 0.001, spreadRateRoundTrip: 0.00008, slippageRatePerSide: 0.00002 });
  });

  it('does not produce execution costs when spread assumptions are missing or invalid', () => {
    expect(resolveSymbolExecutionCosts({ symbol: 'BTCUSD', feeRates: {}, slippageRates: {}, ...defaults })).toBeUndefined();
    expect(resolveSymbolExecutionCosts({ symbol: 'BTCUSD', spreadRateRoundTrip: 1, feeRates: {}, slippageRates: {}, ...defaults })).toBeUndefined();
  });
});

describe('decision service risk context', () => {
  it('analyzes without loading or requiring a paper account', async () => {
    const { decision } = await analyze({
      symbol: 'BTCUSD', timeframe: '1h', candles, candleClosure: 'verified_closed', dataState: 'ready',
      dataSource: { provider: 'test', fetchedAt: Date.now(), datasetId: 'healthy-dataset' },
    });

    expect(decision.result.stages.riskApproval.status).toBe('not_applicable');
    expect(decision.result.stages.riskApproval.reasons.join(' ')).toMatch(/no account or execution/i);
  });
});
