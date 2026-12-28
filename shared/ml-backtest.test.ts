import { describe, expect, it } from 'vitest';
import { runHistoricalBacktest } from './ml-backtest';

const zeroCosts = { feeRatePerSide: 0, spreadRateRoundTrip: 0, slippageRatePerSide: 0 };

describe('historical ML backtest simulator', () => {
  it('simulates BUY and SELL entries with compounded equity and separate regime metrics', () => {
    const result = runHistoricalBacktest({
      predictions: [2, 0, 1, 2, 0],
      forwardReturns: [0.02, -0.01, 0, -0.03, -0.01],
      regimes: ['trend', 'range', 'range', 'trend', 'high-vol'],
      horizonBars: 1,
      costs: zeroCosts,
    });
    expect(result.trades).toBe(4);
    expect(result.buyTrades).toBe(2);
    expect(result.sellTrades).toBe(2);
    expect(result.wins).toBe(3);
    expect(result.losses).toBe(1);
    expect(result.byRegime.trend?.trades).toBe(2);
    expect(result.byRegime.range?.trades).toBe(1);
    expect(result.byDirection.BUY.trades).toBe(2);
    expect(result.byDirection.SELL.trades).toBe(2);
    expect(result.byDirection.BUY.wins).toBe(1);
    expect(result.byDirection.SELL.wins).toBe(2);
    expect(result.netReturnPct).toBeGreaterThan(0);
  });

  it('uses executable direction-specific returns without charging spread twice', () => {
    const result = runHistoricalBacktest({
      predictions: [2, 0],
      // Mid returns are intentionally not used when executable quote returns are supplied.
      forwardReturns: [0.02, -0.02],
      directionalForwardReturns: { buy: [0.008, 0.008], sell: [0.006, 0.006] },
      regimes: ['trend', 'trend'],
      horizonBars: 1,
      costs: { feeRatePerSide: 0.001, spreadRateRoundTrip: 0, slippageRatePerSide: 0 },
    });
    expect(result.roundTripCostPct).toBeCloseTo(0.2, 10);
    expect(result.byDirection.BUY.averageNetReturnPct).toBeCloseTo(0.6, 8);
    expect(result.byDirection.SELL.averageNetReturnPct).toBeCloseTo(0.4, 8);
  });

  it('deducts round-trip commission, spread and slippage from every trade', () => {
    const result = runHistoricalBacktest({
      predictions: [2, 0], forwardReturns: [0.01, -0.01], regimes: ['trend', 'trend'], horizonBars: 1,
      costs: { feeRatePerSide: 0.001, spreadRateRoundTrip: 0.002, slippageRatePerSide: 0.0005 },
    });
    expect(result.roundTripCostPct).toBeCloseTo(0.5, 10);
    expect(result.trades).toBe(2);
    expect(result.wins).toBe(2);
  });

  it('does not open overlapping trades and counts ignored signals while a trade is open', () => {
    const result = runHistoricalBacktest({
      predictions: [2, 0, 2, 1, 0, 2], forwardReturns: [0.01, -0.02, 0.03, 0, -0.01, 0.02],
      regimes: Array(6).fill('trend'), horizonBars: 3, costs: zeroCosts,
    });
    expect(result.trades).toBe(2);
    expect(result.skippedSignalsWhileInPosition).toBe(3);
  });

  it('uses candle indices to avoid overlapping trades even when samples are sparse', () => {
    const result = runHistoricalBacktest({
      predictions: [2, 0, 2], forwardReturns: [0.01, -0.01, 0.02], regimes: ['trend', 'range', 'trend'],
      sampleIndices: [10, 12, 15], horizonBars: 5, costs: zeroCosts,
    });
    expect(result.trades).toBe(2);
    expect(result.skippedSignalsWhileInPosition).toBe(1);
  });

  it('reports drawdown and profit factor', () => {
    const result = runHistoricalBacktest({
      predictions: [2, 2, 0], forwardReturns: [0.1, -0.2, 0.05], regimes: ['a', 'a', 'b'],
      horizonBars: 1, costs: zeroCosts,
    });
    expect(result.maxDrawdownPct).toBeGreaterThan(0);
    expect(result.profitFactor).toBeGreaterThan(0);
  });

  it('returns an empty report when every prediction is NO_TRADE', () => {
    const result = runHistoricalBacktest({
      predictions: [1, 1], forwardReturns: [0, 0], regimes: ['range', 'range'],
      horizonBars: 5, costs: zeroCosts,
    });
    expect(result.trades).toBe(0);
    expect(result.netReturnPct).toBe(0);
    expect(result.profitFactor).toBe(0);
  });

  it('rejects malformed inputs and impossible cost assumptions', () => {
    const base = { predictions: [2], forwardReturns: [0.01], regimes: ['trend'], horizonBars: 5, costs: zeroCosts };
    expect(() => runHistoricalBacktest({ ...base, predictions: [3] })).toThrow(/signals/);
    expect(() => runHistoricalBacktest({ ...base, forwardReturns: [Number.NaN] })).toThrow(/signals/);
    expect(() => runHistoricalBacktest({ ...base, costs: { ...zeroCosts, feeRatePerSide: 1 } })).toThrow(/cost rates/);
    expect(() => runHistoricalBacktest({ ...base, sampleIndices: [1, 1] })).toThrow(/increasing/);
  });
});
