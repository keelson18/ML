import type { Candle, Timeframe } from './types';
import { atr, findSwings } from './indicators';

export type StructureState = 'bullish' | 'bearish' | 'ranging' | 'consolidating' | 'unknown';
export type StructureEventType = 'HH' | 'HL' | 'LH' | 'LL' | 'BOS' | 'CHoCH' | 'EQH' | 'EQL' | 'SWEEP';

export interface StructurePoint {
  /** Index of the pivot candle in the supplied candle series. */
  index: number;
  /** Pivot candle time in Unix seconds. */
  time: number;
  /** First time the pivot was knowable, after right-side confirmation bars. */
  confirmationTime: number;
  confirmationIndex: number;
  value: number;
  type: 'high' | 'low';
  timeframe?: Timeframe;
}

export interface StructureEvent {
  type: StructureEventType;
  /** Index of the candle on which this event became knowable. */
  index: number;
  time: number;
  pivotTime?: number;
  confirmationTime: number;
  sourceCandleTime: number;
  timeframe?: Timeframe;
  value: number;
  level?: number;
  invalidation?: number;
  strength: number;
  lifecycle?: 'confirmed_break' | 'wick_sweep';
  description: string;
}

export interface MarketStructure {
  state: StructureState;
  status: 'ready' | 'insufficient' | 'invalid';
  reasons: string[];
  events: StructureEvent[];
  highs: StructurePoint[];
  lows: StructurePoint[];
  lastBreakout: StructureEvent | null;
  trendStrength: number;
}

export const MARKET_STRUCTURE_CONFIG = {
  version: 'market-structure-2.0.0',
  lookback: 50,
  pivotLeft: 3,
  pivotRight: 3,
  minimumConfirmedSwingsPerSide: 3,
  bosAtrBuffer: 0.1,
  recencyDecay: 0.65,
} as const;

function empty(status: MarketStructure['status'], reason: string): MarketStructure {
  return { state: 'unknown', status, reasons: [reason], events: [], highs: [], lows: [], lastBreakout: null, trendStrength: 0 };
}

function validSeries(candles: Candle[]): boolean {
  let previous = -Infinity;
  return candles.every((candle) => {
    const values = [candle.time, candle.open, candle.high, candle.low, candle.close, candle.volume];
    const valid = values.every(Number.isFinite)
      && Number.isSafeInteger(candle.time) && candle.time > previous
      && candle.open > 0 && candle.high > 0 && candle.low > 0 && candle.close > 0 && candle.volume >= 0
      && candle.high >= Math.max(candle.open, candle.close, candle.low)
      && candle.low <= Math.min(candle.open, candle.close, candle.high);
    previous = candle.time;
    return valid;
  });
}

function progression(points: StructurePoint[], kind: 'high' | 'low', atrValues: number[]): { score: number; relations: StructureEventType[] } {
  const relations: StructureEventType[] = [];
  for (let index = 1; index < points.length; index++) {
    const current = points[index]!;
    const previous = points[index - 1]!;
    // Equal highs/lows are a market-structure concept, not an exact floating-point match.
    // Normalize the tolerance to volatility at the time the newer pivot became confirmed.
    const pivotAtr = atrValues[current.confirmationIndex] ?? atrValues.at(-1) ?? 0;
    const tolerance = Number.isFinite(pivotAtr) && pivotAtr > 0 ? pivotAtr * 0.1 : Math.abs(previous.value) * 1e-6;
    const difference = current.value - previous.value;
    relations.push(Math.abs(difference) <= tolerance ? (kind === 'high' ? 'EQH' : 'EQL')
      : difference > 0 ? (kind === 'high' ? 'HH' : 'HL') : (kind === 'high' ? 'LH' : 'LL'));
  }
  const recent = relations.slice(-3);
  if (recent.length < 2) return { score: 0, relations };
  let weighted = 0;
  let weights = 0;
  recent.forEach((relation, index) => {
    const weight = MARKET_STRUCTURE_CONFIG.recencyDecay ** (recent.length - index - 1);
    const direction = relation === 'HH' || relation === 'HL' ? 1 : relation === 'LH' || relation === 'LL' ? -1 : 0;
    weighted += direction * weight;
    weights += weight;
  });
  return { score: weights ? weighted / weights : 0, relations };
}

function eventForRelation(type: StructureEventType, point: StructurePoint, previous: StructurePoint, atrValues: number[]): StructureEvent {
  const pivotAtr = atrValues[point.confirmationIndex];
  const move = Math.abs(point.value - previous.value);
  const strength = Number.isFinite(pivotAtr) && pivotAtr! > 0
    ? Math.min(1, move / pivotAtr!)
    : Math.min(1, move / Math.max(Number.EPSILON, Math.abs(previous.value)));
  return {
    type,
    index: point.confirmationIndex,
    time: point.confirmationTime,
    pivotTime: point.time,
    confirmationTime: point.confirmationTime,
    sourceCandleTime: point.time,
    timeframe: point.timeframe,
    value: point.value,
    strength,
    description: `${type}: confirmed ${point.type} pivot ${point.value.toPrecision(7)} against ${previous.value.toPrecision(7)}.`,
  };
}

/**
 * Analyze only confirmed swing pivots. Events are timestamped when they become
 * knowable, while pivotTime preserves the earlier source-bar timestamp.
 */
export function analyzeMarketStructure(candles: Candle[], lookback = MARKET_STRUCTURE_CONFIG.lookback, timeframe?: Timeframe): MarketStructure {
  if (!Number.isInteger(lookback) || lookback < MARKET_STRUCTURE_CONFIG.pivotLeft + MARKET_STRUCTURE_CONFIG.pivotRight + 2) return empty('invalid', 'Structure lookback is invalid.');
  if (candles.length < lookback) return empty('insufficient', `At least ${lookback} candles are required; received ${candles.length}.`);
  if (!validSeries(candles)) return empty('invalid', 'Candles are malformed or not strictly chronological.');

  const offset = candles.length - lookback;
  const slice = candles.slice(offset);
  const raw = findSwings(slice, MARKET_STRUCTURE_CONFIG.pivotLeft, MARKET_STRUCTURE_CONFIG.pivotRight);
  const highs: StructurePoint[] = raw.highs.map((point) => ({ ...point, index: point.index + offset,
    confirmationIndex: point.confirmationIndex + offset, type: 'high', timeframe }));
  const lows: StructurePoint[] = raw.lows.map((point) => ({ ...point, index: point.index + offset,
    confirmationIndex: point.confirmationIndex + offset, type: 'low', timeframe }));
  if (highs.length < MARKET_STRUCTURE_CONFIG.minimumConfirmedSwingsPerSide || lows.length < MARKET_STRUCTURE_CONFIG.minimumConfirmedSwingsPerSide) {
    return { ...empty('insufficient', `Confirmed structure requires ${MARKET_STRUCTURE_CONFIG.minimumConfirmedSwingsPerSide} swing highs and lows; found ${highs.length} and ${lows.length}.`), highs, lows };
  }

  const structureAtr = atr(candles, 14);
  const highProgress = progression(highs, 'high', structureAtr);
  const lowProgress = progression(lows, 'low', structureAtr);
  const events: StructureEvent[] = [];
  for (let index = 1; index < highs.length; index++) {
    const type = highProgress.relations[index - 1]!;
    if (type !== 'EQH') events.push(eventForRelation(type, highs[index]!, highs[index - 1]!, structureAtr));
    else events.push({ ...eventForRelation(type, highs[index]!, highs[index - 1]!, structureAtr), strength: 0.5, description: 'Confirmed equal highs.' });
  }
  for (let index = 1; index < lows.length; index++) {
    const type = lowProgress.relations[index - 1]!;
    if (type !== 'EQL') events.push(eventForRelation(type, lows[index]!, lows[index - 1]!, structureAtr));
    else events.push({ ...eventForRelation(type, lows[index]!, lows[index - 1]!, structureAtr), strength: 0.5, description: 'Confirmed equal lows.' });
  }

  const bullish = highProgress.score >= 0.4 && lowProgress.score >= 0.4;
  const bearish = highProgress.score <= -0.4 && lowProgress.score <= -0.4;
  let state: StructureState = bullish ? 'bullish' : bearish ? 'bearish' : 'unknown';
  const trendStrength = state === 'unknown' ? 0 : Math.min(1, (Math.abs(highProgress.score) + Math.abs(lowProgress.score)) / 2);
  const lastIndex = candles.length - 1;
  const lastCandle = candles[lastIndex]!;
  const atrValues = atr(candles.slice(-Math.min(candles.length, lookback)));
  const currentAtr = atrValues.at(-1);
  const buffer = currentAtr !== undefined && Number.isFinite(currentAtr) ? currentAtr * MARKET_STRUCTURE_CONFIG.bosAtrBuffer : 0;
  const previousHigh = [...highs].reverse().find((point) => point.confirmationIndex < lastIndex);
  const previousLow = [...lows].reverse().find((point) => point.confirmationIndex < lastIndex);
  let lastBreakout: StructureEvent | null = null;

  if (previousHigh && lastCandle.close > previousHigh.value + buffer) {
    lastBreakout = { type: 'BOS', index: lastIndex, time: lastCandle.time, confirmationTime: lastCandle.time,
      sourceCandleTime: lastCandle.time, timeframe, value: lastCandle.close, level: previousHigh.value,
      invalidation: previousHigh.value - buffer, strength: Math.min(1, Math.max(0, (lastCandle.close - previousHigh.value) / Math.max(currentAtr ?? 0, Number.EPSILON))),
      lifecycle: 'confirmed_break', description: `Completed candle closed above confirmed swing high ${previousHigh.value.toPrecision(7)}.` };
    events.push(lastBreakout);
  } else if (previousHigh && lastCandle.high > previousHigh.value + buffer) {
    events.push({ type: 'SWEEP', index: lastIndex, time: lastCandle.time, confirmationTime: lastCandle.time,
      sourceCandleTime: lastCandle.time, timeframe, value: lastCandle.high, level: previousHigh.value,
      invalidation: previousHigh.value, strength: 0.5, lifecycle: 'wick_sweep',
      description: `Wick traded above ${previousHigh.value.toPrecision(7)} but the candle did not confirm a close above it.` });
  }
  if (previousLow && lastCandle.close < previousLow.value - buffer) {
    lastBreakout = { type: 'BOS', index: lastIndex, time: lastCandle.time, confirmationTime: lastCandle.time,
      sourceCandleTime: lastCandle.time, timeframe, value: lastCandle.close, level: previousLow.value,
      invalidation: previousLow.value + buffer, strength: Math.min(1, Math.max(0, (previousLow.value - lastCandle.close) / Math.max(currentAtr ?? 0, Number.EPSILON))),
      lifecycle: 'confirmed_break', description: `Completed candle closed below confirmed swing low ${previousLow.value.toPrecision(7)}.` };
    events.push(lastBreakout);
  } else if (previousLow && lastCandle.low < previousLow.value - buffer) {
    events.push({ type: 'SWEEP', index: lastIndex, time: lastCandle.time, confirmationTime: lastCandle.time,
      sourceCandleTime: lastCandle.time, timeframe, value: lastCandle.low, level: previousLow.value,
      invalidation: previousLow.value, strength: 0.5, lifecycle: 'wick_sweep',
      description: `Wick traded below ${previousLow.value.toPrecision(7)} but the candle did not confirm a close below it.` });
  }

  if (state === 'bullish' && previousLow && lastCandle.close < previousLow.value - buffer) {
    events.push({ type: 'CHoCH', index: lastIndex, time: lastCandle.time, confirmationTime: lastCandle.time,
      sourceCandleTime: lastCandle.time, timeframe, value: lastCandle.close, level: previousLow.value,
      invalidation: previousLow.value + buffer, strength: trendStrength, lifecycle: 'confirmed_break',
      description: 'Confirmed bearish change of character: a completed candle broke the protected higher-low structure.' });
  } else if (state === 'bearish' && previousHigh && lastCandle.close > previousHigh.value + buffer) {
    events.push({ type: 'CHoCH', index: lastIndex, time: lastCandle.time, confirmationTime: lastCandle.time,
      sourceCandleTime: lastCandle.time, timeframe, value: lastCandle.close, level: previousHigh.value,
      invalidation: previousHigh.value - buffer, strength: trendStrength, lifecycle: 'confirmed_break',
      description: 'Confirmed bullish change of character: a completed candle broke the protected lower-high structure.' });
  }

  if (state === 'unknown' && Number.isFinite(currentAtr) && highs.slice(-3).length === 3 && lows.slice(-3).length === 3) {
    const lastHighs = highs.slice(-3).map(({ value }) => value);
    const lastLows = lows.slice(-3).map(({ value }) => value);
    const highStability = Math.max(...lastHighs) - Math.min(...lastHighs) <= currentAtr!;
    const lowStability = Math.max(...lastLows) - Math.min(...lastLows) <= currentAtr!;
    if (highStability && lowStability && !lastBreakout) state = 'ranging';
  }

  return { state, status: 'ready', reasons: state === 'unknown' ? ['Recent confirmed swing progression is mixed or inconclusive.'] : [],
    events: events.sort((left, right) => left.time - right.time || left.index - right.index), highs, lows, lastBreakout, trendStrength };
}

export function getStructureSummary(structure: MarketStructure): string {
  const parts = [`Market structure is **${structure.state.toUpperCase()}**`];
  if (structure.status !== 'ready') parts.push(`(${structure.status}: ${structure.reasons.join(' ')})`);
  if (structure.trendStrength > 0) parts.push(`with structural score ${(structure.trendStrength * 100).toFixed(0)}%`);
  const recentEvents = structure.events.slice(-3);
  if (recentEvents.length) parts.push(`\nRecent confirmed events: ${recentEvents.map((event) => event.description).join(' ')}`);
  return parts.join(' ');
}
