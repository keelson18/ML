import { describe, expect, it } from 'vitest';
import type { Candle } from '../lib/types';
import { movingAverageOverlay, planOverlays, signalMarkersOverlay, toLineWidth } from './price-chart-overlays';

const colors = { primary: '#3b82f6', success: '#22c55e', danger: '#ef4444' };

describe('price chart overlays', () => {
  it('marks grouped signals at the supplied closed candle time', () => {
    const overlay = signalMarkersOverlay([
      { strategy: 'Trend Following', side: 'buy', confidence: 0.7, reason: 'Uptrend' },
      { strategy: 'Bullish Engulfing', side: 'buy', confidence: 0.6, reason: 'Pattern' },
      { strategy: 'Triangle', side: 'neutral', confidence: 0.5, reason: 'Pending breakout' },
      { strategy: 'Mean Reversion', side: 'sell', confidence: 0.55, reason: 'Downside' },
    ], 1_767_225_600, colors);

    expect(overlay).toEqual({ type: 'markers', data: [
      { time: 1_767_225_600, position: 'belowBar', shape: 'arrowUp', color: colors.success, text: 'BUY × 2' },
      { time: 1_767_225_600, position: 'aboveBar', shape: 'arrowDown', color: colors.danger, text: 'SELL × 1' },
      { time: 1_767_225_600, position: 'inBar', shape: 'circle', color: colors.primary, text: 'NEUTRAL × 1' },
    ] });
    expect(signalMarkersOverlay([], 1_767_225_600, colors)).toBeNull();
    expect(signalMarkersOverlay([{ strategy: 'Signal', side: 'buy', confidence: 0.5, reason: 'test' }], null, colors)).toBeNull();
  });

  it('produces an empty plan without overlays', () => {
    expect(planOverlays(undefined, colors)).toEqual({ lines: [], markers: [], priceLines: [], zones: [] });
    expect(planOverlays([], colors)).toEqual({ lines: [], markers: [], priceLines: [], zones: [] });
  });

  it('plans line, marker, and price-line overlays with theme colors', () => {
    const plan = planOverlays([
      {
        type: 'line',
        data: [
          { time: 100, value: 10 },
          { time: Number.NaN, value: 20 },
        ],
        width: 7,
      },
      {
        type: 'markers',
        data: [{ time: 100, position: 'aboveBar', shape: 'arrowUp', text: 'entry' }],
      },
      { type: 'priceLines', data: [{ price: 12, title: 'stop' }] },
    ], colors);

    expect(plan.lines).toHaveLength(1);
    expect(plan.lines[0]).toMatchObject({ color: colors.primary, width: 4 });
    expect(plan.lines[0]!.data).toEqual([{ time: 100, value: 10 }]);
    expect(plan.markers).toEqual([{
      time: 100,
      position: 'aboveBar',
      shape: 'arrowUp',
      color: colors.primary,
      text: 'entry',
    }]);
    expect(plan.priceLines).toEqual([{ price: 12, color: colors.primary, title: 'stop' }]);
  });

  it('clamps overlay widths and ignores non-finite values', () => {
    expect(toLineWidth(undefined)).toBe(2);
    expect(toLineWidth(0)).toBe(1);
    expect(toLineWidth(99)).toBe(4);
    expect(planOverlays([{ type: 'priceLines', data: [{ price: Number.NaN }] }], colors).priceLines).toEqual([]);
  });

  it('keeps SMC zones bounded by their source and chart times with readable lifecycle metadata', () => {
    const plan = planOverlays([{ type: 'zones', data: [
      { id: 'ob-1', kind: 'order_block', configVersion: 'smc-2.0.0', direction: 'bullish', timeframe: '4h', startTime: 100, endTime: 200, low: 10, high: 12, status: 'active' },
      { id: 'invalid', kind: 'fair_value_gap', configVersion: 'smc-2.0.0', direction: 'bearish', timeframe: '1h', startTime: 200, endTime: 100, low: 12, high: 11, status: 'invalidated' },
    ] }], colors);
    expect(plan.zones).toEqual([{ id: 'ob-1', data: [{ time: 100, value: 12 }, { time: 200, value: 12 }], low: 10, high: 12,
      color: colors.success, label: 'order block', configVersion: 'smc-2.0.0', timeframe: '4h', status: 'active' }]);
  });

  it('builds a moving-average overlay from closed candle closes', () => {
    const candles: Candle[] = [1, 2, 3, 4].map((close, index) => ({
      time: 1_767_225_600 + index * 60,
      open: close,
      high: close,
      low: close,
      close,
      volume: 1,
    }));
    expect(movingAverageOverlay(candles, 2)).toEqual({
      type: 'line',
      data: [
        { time: candles[1]!.time, value: 1.5 },
        { time: candles[2]!.time, value: 2.5 },
        { time: candles[3]!.time, value: 3.5 },
      ],
    });
    expect(movingAverageOverlay(candles, 5)).toBeNull();
  });
});
