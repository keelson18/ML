import type {
  LineWidth,
  SeriesMarkerBarPosition,
  SeriesMarkerShape,
  Time,
} from 'lightweight-charts';
import type { Candle, Side, Signal } from '../lib/types';

export interface OverlayLine {
  type: 'line';
  data: Array<{ time: number; value: number }>;
  color?: string;
  width?: number;
}

export interface OverlayMarkers {
  type: 'markers';
  data: Array<{
    time: number;
    position: SeriesMarkerBarPosition;
    shape?: SeriesMarkerShape;
    color?: string;
    text?: string;
  }>;
}

export interface OverlayPriceLines {
  type: 'priceLines';
  data: Array<{ price: number; color?: string; title?: string }>;
}

export interface OverlayZones {
  type: 'zones';
  data: Array<{
    id: string;
    kind: 'order_block' | 'fair_value_gap' | 'liquidity_pool' | 'dealing_range';
    configVersion: string;
    direction: 'bullish' | 'bearish' | 'neutral' | 'range';
    timeframe: string;
    startTime: number;
    endTime: number;
    low: number;
    high: number;
    status: string;
    color?: string;
  }>;
}

export type ChartOverlay = OverlayLine | OverlayMarkers | OverlayPriceLines | OverlayZones;

export interface PatternAnnotation {
  name: string;
  direction: string;
  reason: string;
}

export interface DecisionPlanAnnotation {
  side: 'BUY' | 'SELL';
  entry: number;
  invalidation: number;
  targets: number[];
}

/** Mark canonical detector results on their evaluated candle; never guess a different bar. */
export function detectedPatternsOverlay(
  patterns: PatternAnnotation[],
  time: number | null,
  candles: Candle[],
  colors: { primary: string; success: string; danger: string },
): OverlayMarkers | null {
  if (time === null || !Number.isFinite(time) || !candles.some((candle) => candle.time === time) || patterns.length === 0) return null;
  const markers: OverlayMarkers['data'] = [];
  for (const direction of ['bullish', 'bearish', 'neutral'] as const) {
    const matches = patterns.filter((pattern) => pattern.direction.toLowerCase() === direction);
    if (!matches.length) continue;
    markers.push({
      time,
      position: direction === 'bullish' ? 'belowBar' : direction === 'bearish' ? 'aboveBar' : 'inBar',
      shape: direction === 'bullish' ? 'arrowUp' : direction === 'bearish' ? 'arrowDown' : 'circle',
      color: direction === 'bullish' ? colors.success : direction === 'bearish' ? colors.danger : colors.primary,
      text: `Pattern: ${matches.map(({ name }) => name).join(', ')}`,
    });
  }
  return markers.length ? { type: 'markers', data: markers } : null;
}

export function decisionPlanOverlay(
  plan: DecisionPlanAnnotation | null,
  colors: { success: string; danger: string; primary: string },
): OverlayPriceLines | null {
  if (!plan || ![plan.entry, plan.invalidation, ...plan.targets].every(Number.isFinite)) return null;
  return {
    type: 'priceLines',
    data: [
      { price: plan.entry, color: colors.primary, title: `${plan.side} plan · Entry` },
      { price: plan.invalidation, color: colors.danger, title: 'Plan invalidation' },
      ...plan.targets.map((price, index) => ({ price, color: colors.success, title: `Target ${index + 1}` })),
    ],
  };
}

// Group signals at their evaluated closed-bar time; no candle or signal time is synthesized.
export function signalMarkersOverlay(
  signals: Signal[],
  time: number | null,
  colors: { primary: string; success: string; danger: string },
): OverlayMarkers | null {
  if (time === null || !Number.isFinite(time) || signals.length === 0) return null;
  const counts: Record<Side, number> = { buy: 0, sell: 0, neutral: 0 };
  for (const signal of signals) counts[signal.side] += 1;
  const markers: OverlayMarkers['data'] = [];
  for (const side of ['buy', 'sell', 'neutral'] as const) {
    const count = counts[side];
    if (!count) continue;
    markers.push({
      time,
      position: side === 'buy' ? 'belowBar' : side === 'sell' ? 'aboveBar' : 'inBar',
      shape: side === 'buy' ? 'arrowUp' : side === 'sell' ? 'arrowDown' : 'circle',
      color: side === 'buy' ? colors.success : side === 'sell' ? colors.danger : colors.primary,
      text: `${side === 'neutral' ? 'NEUTRAL' : side.toUpperCase()} × ${count}`,
    });
  }
  return { type: 'markers', data: markers };
}

export interface PlannedLine {
  data: Array<{ time: Time; value: number }>;
  color: string;
  width: LineWidth;
}

export interface PlannedMarker {
  time: Time;
  position: SeriesMarkerBarPosition;
  shape: SeriesMarkerShape;
  color: string;
  text?: string;
}

export interface PlannedPriceLine {
  price: number;
  color: string;
  title: string;
}

export interface PlannedZone {
  id: string;
  data: Array<{ time: Time; value: number }>;
  low: number;
  high: number;
  color: string;
  label: string;
  configVersion: string;
  timeframe: string;
  status: string;
}

export interface OverlayPlan {
  lines: PlannedLine[];
  markers: PlannedMarker[];
  priceLines: PlannedPriceLine[];
  zones: PlannedZone[];
}

const LINE_WIDTHS: readonly LineWidth[] = [1, 2, 3, 4];

/** Lightweight Charts only accepts 1–4; clamp arbitrary overlay widths to the nearest valid value. */
export function toLineWidth(width: number | undefined): LineWidth {
  if (width === undefined || !Number.isFinite(width)) return 2;
  return LINE_WIDTHS.reduce((best, candidate) => (
    Math.abs(candidate - width) < Math.abs(best - width) ? candidate : best
  ), 2);
}

/**
 * Converts caller-supplied overlays into chart-ready data. Pure so that overlay
 * behavior can be tested without a DOM or a chart instance.
 */
export function planOverlays(
  overlays: ChartOverlay[] | undefined,
  colors: { primary: string; success: string; danger: string },
): OverlayPlan {
  const plan: OverlayPlan = { lines: [], markers: [], priceLines: [], zones: [] };
  for (const overlay of overlays ?? []) {
    if (overlay.type === 'line') {
      const data = overlay.data
        .filter((point) => Number.isFinite(point.time) && Number.isFinite(point.value))
        .map((point) => ({ time: point.time as Time, value: point.value }));
      if (data.length) plan.lines.push({ data, color: overlay.color ?? colors.primary, width: toLineWidth(overlay.width) });
    } else if (overlay.type === 'markers') {
      const markers = overlay.data
        .filter((marker) => Number.isFinite(marker.time))
        .map((marker) => ({
          time: marker.time as Time,
          position: marker.position,
          shape: marker.shape ?? 'circle',
          color: marker.color ?? colors.primary,
          ...(marker.text === undefined ? {} : { text: marker.text }),
        }));
      plan.markers.push(...markers);
    } else if (overlay.type === 'priceLines') {
      const priceLines = overlay.data
        .filter((line) => Number.isFinite(line.price))
        .map((line) => ({
          price: line.price,
          color: line.color ?? colors.primary,
          title: line.title ?? '',
        }));
      plan.priceLines.push(...priceLines);
    } else if (overlay.type === 'zones') {
      for (const zone of overlay.data) {
        if (![zone.startTime, zone.endTime, zone.low, zone.high].every(Number.isFinite)
          || zone.startTime >= zone.endTime || zone.low <= 0 || zone.high < zone.low) continue;
        const directionColor = zone.direction === 'bullish' ? colors.success : zone.direction === 'bearish' ? colors.danger : colors.primary;
        plan.zones.push({ id: zone.id, data: [{ time: zone.startTime as Time, value: zone.high }, { time: zone.endTime as Time, value: zone.high }],
          low: zone.low, high: zone.high, color: zone.color ?? directionColor, label: zone.kind.replaceAll('_', ' '),
          configVersion: zone.configVersion, timeframe: zone.timeframe, status: zone.status });
      }
    }
  }
  return plan;
}

/** Simple moving-average overlay for callers that want a trend line on the price chart. */
export function movingAverageOverlay(candles: Candle[], period: number, color?: string): OverlayLine | null {
  if (!Number.isInteger(period) || period < 1 || candles.length < period) return null;
  const data: Array<{ time: number; value: number }> = [];
  for (let index = period - 1; index < candles.length; index += 1) {
    let sum = 0;
    for (let cursor = index - period + 1; cursor <= index; cursor += 1) sum += candles[cursor]!.close;
    data.push({ time: candles[index]!.time, value: sum / period });
  }
  return data.length ? { type: 'line', data, ...(color === undefined ? {} : { color }) } : null;
}
