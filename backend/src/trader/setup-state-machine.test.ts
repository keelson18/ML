import { describe, expect, it } from 'vitest';
import { advanceSetup, applySetupEvidence, setupFromBreakoutRetest, setupFromContinuationPoi, setupFromLiquiditySweep, setupFromRangeReversal, startSetup, type SetupEvidence } from './setup-state-machine';
import type { LiquidityZone, MarketZone } from '../../../src/lib/smc';

const evidence = (id: string, kind: SetupEvidence['kind'], candleTime: number, price = 100): SetupEvidence => ({ id, kind, candleTime, price, detail: id });

describe('versioned SMC setup state machine', () => {
  it('requires ordered sweep, reclaim, and reversal evidence before triggering', () => {
    const started = startSetup({ type: 'sweep-reversal', symbol: 'BTCUSD', datasetId: 'dataset-a', direction: 'bullish',
      firstEvidence: evidence('sweep-1', 'pool_swept', 100), expiresAt: 200, invalidation: 95 });
    expect(started.state.lifecycle).toBe('waiting');
    const outOfOrder = applySetupEvidence(started.state, evidence('reversal-early', 'reversal_confirmed', 101), 101);
    expect(outOfOrder.accepted).toBe(false);
    expect(outOfOrder.state.step).toBe(1);
    const reclaimed = applySetupEvidence(started.state, evidence('reclaim-1', 'pool_reclaimed', 102), 102);
    const triggered = applySetupEvidence(reclaimed.state, evidence('reversal-1', 'reversal_confirmed', 103), 103);
    expect(triggered.state.lifecycle).toBe('triggered');
    expect(triggered.state.evidenceIds).toEqual(['sweep-1', 'reclaim-1', 'reversal-1']);
  });

  it('rejects future evidence, deduplicates events, and expires after the configured bar', () => {
    const started = startSetup({ type: 'breakout-retest', symbol: 'BTCUSD', datasetId: 'dataset-a', direction: 'bullish',
      firstEvidence: evidence('break-1', 'breakout_confirmed', 100), expiresAt: 105, invalidation: 95 });
    expect(applySetupEvidence(started.state, evidence('future', 'retest_held', 500), 102).accepted).toBe(false);
    expect(applySetupEvidence(started.state, evidence('break-1', 'breakout_confirmed', 100), 102).reason).toContain('already applied');
    expect(advanceSetup(started.state, 106, 101).lifecycle).toBe('expired');
  });

  it('invalidates immediately when price crosses the directional thesis boundary', () => {
    const started = startSetup({ type: 'continuation-pullback', symbol: 'BTCUSD', datasetId: 'dataset-a', direction: 'bullish',
      firstEvidence: evidence('trend-1', 'trend_aligned', 100), expiresAt: 200, invalidation: 95 });
    expect(advanceSetup(started.state, 102, 94).lifecycle).toBe('invalidated');
  });

  it('uses deterministic setup identity for the same origin evidence', () => {
    const input = { type: 'range-reversal' as const, symbol: 'BTCUSD', datasetId: 'dataset-a', direction: 'bearish' as const,
      firstEvidence: evidence('range-1', 'range_boundary_touched', 100), expiresAt: 200, invalidation: 105 };
    expect(startSetup(input).state.id).toBe(startSetup(input).state.id);
  });

  it('adapts a reclaimed low-side liquidity sweep into ordered bullish reversal evidence', () => {
    const zone = {
      id: 'pool-low-1', type: 'below_lows', status: 'reclaimed', price: 95, low: 94.9, high: 95.1, tolerance: 0.1,
      sweep: { sweptAt: 100, reclaimedAt: 100, followThroughAt: 101, wickPenetration: 0.4, penetrationAtr: 0.3, followThrough: true },
    } as LiquidityZone;
    const state = setupFromLiquiditySweep({ symbol: 'BTCUSD', datasetId: 'dataset-a', timeframeSeconds: 60, zone });
    expect(state).toMatchObject({ type: 'sweep-reversal', direction: 'bullish', lifecycle: 'triggered', step: 3 });
    expect(state?.evidenceIds).toHaveLength(3);
  });

  it('accepts a valid reclaimed sweep whose Unix timestamp is zero', () => {
    const zone = {
      id: 'pool-low-epoch', type: 'below_lows', status: 'reclaimed', price: 95, low: 94.9, high: 95.1, tolerance: 0.1,
      sweep: { sweptAt: 0, reclaimedAt: 0, followThroughAt: 1, wickPenetration: 0.4, penetrationAtr: 0.3, followThrough: true },
    } as LiquidityZone;
    const state = setupFromLiquiditySweep({ symbol: 'BTCUSD', datasetId: 'epoch-dataset', timeframeSeconds: 60, zone });
    expect(state).toMatchObject({ lifecycle: 'triggered', step: 3, direction: 'bullish' });
  });

  it('rejects invalid setup configuration instead of accepting malformed evidence', () => {
    const result = startSetup({ type: 'sweep-reversal', symbol: 'BTCUSD', datasetId: 'dataset-a', direction: 'bullish',
      firstEvidence: evidence('bad-expiry', 'pool_swept', 100), expiresAt: 99, invalidation: 95 });
    expect(result.accepted).toBe(false);
    expect(result.state.lifecycle).toBe('invalidated');
    expect(result.reason).toContain('input is invalid');
  });

  it('confirms a breakout-retest only after a held retest and a later continuation close', () => {
    const event = { type: 'BOS', index: 0, time: 100, confirmationTime: 100, sourceCandleTime: 100, value: 101, level: 100,
      invalidation: 98, strength: 1, lifecycle: 'confirmed_break', description: 'Completed candle closed above confirmed swing.' } as const;
    const candles = [
      { time: 101, open: 100.5, high: 101, low: 99.8, close: 100.3, volume: 1 },
      { time: 102, open: 100.3, high: 102, low: 100.2, close: 101.5, volume: 1 },
    ];
    const state = setupFromBreakoutRetest({ symbol: 'BTCUSD', datasetId: 'dataset-a', timeframeSeconds: 60, direction: 'bullish', event, candles, tolerance: 0.2 });
    expect(state).toMatchObject({ type: 'breakout-retest', lifecycle: 'triggered', step: 3 });
  });

  it('confirms a range reversal from boundary rejection and opposing liquidity', () => {
    const range = { id: 'range-1', direction: 'range', low: 95, high: 105, mid: 100 } as MarketZone;
    const pool = { id: 'pool-high', type: 'above_highs', status: 'confirmed', price: 110 } as LiquidityZone;
    const state = setupFromRangeReversal({ symbol: 'BTCUSD', datasetId: 'dataset-a', timeframeSeconds: 60, range,
      candle: { time: 200, open: 95.1, high: 96.5, low: 94.9, close: 96, volume: 1 }, opposingPools: [pool], atr: 1 });
    expect(state).toMatchObject({ type: 'range-reversal', direction: 'bullish', lifecycle: 'triggered', step: 3 });
  });

  it('rejects a single candle that touches and rejects both range boundaries', () => {
    const range = { id: 'range-wide', direction: 'range', low: 95, high: 105, mid: 100 } as MarketZone;
    const state = setupFromRangeReversal({ symbol: 'BTCUSD', datasetId: 'dataset-a', timeframeSeconds: 60, range,
      candle: { time: 200, open: 100, high: 106, low: 94, close: 100, volume: 1 }, opposingPools: [], atr: 1 });
    expect(state).toBeNull();
  });

  it('confirms a continuation pullback after aligned trend, POI touch and rejection', () => {
    const state = setupFromContinuationPoi({ symbol: 'BTCUSD', datasetId: 'dataset-a', timeframeSeconds: 60, trendDirection: 'up', trendTime: 90,
      candle: { time: 100, open: 100.1, high: 101, low: 99.5, close: 100.5, volume: 1 },
      poi: { id: 'ob-1', low: 99, high: 100, direction: 'bullish', status: 'active' }, atr: 1 });
    expect(state).toMatchObject({ type: 'continuation-pullback', direction: 'bullish', lifecycle: 'triggered', step: 3 });
  });
});
