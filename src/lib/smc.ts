import type { Candle, MarketType, Timeframe } from './types';
import { atr, findSwings } from './indicators';

export const SMC_CONFIG = {
  version: 'smc-2.0.0',
  atrPeriod: 14,
  structureLeft: 3,
  structureRight: 3,
  displacementRangeAtr: 1.2,
  displacementBodyAtr: 0.65,
  displacementCloseLocation: 0.7,
  structureBreakBufferAtr: 0.05,
  fvgMinimumGapAtr: 0.05,
  fvgMinimumBodyAtr: 0.5,
  liquidityClusterAtr: 0.15,
  equilibriumHalfWidth: 0.05,
  orderBlockSearchBars: 8,
  maxZoneAgeBars: 500,
} as const;

export interface SMCContext {
  symbol?: string;
  marketType?: MarketType;
  timeframe?: Timeframe;
  tickSize?: number;
  datasetId?: string;
  dataQualityStatus?: 'ready' | 'degraded' | 'stale' | 'failed';
}

export type ZoneLifecycle = 'active' | 'partially_mitigated' | 'mitigated' | 'invalidated' | 'expired';
export interface QualityAssessment {
  score: number;
  components: Record<string, number>;
  explanation: string;
}

interface SMCObjectMetadata {
  symbol?: string;
  marketType?: MarketType;
  timeframe?: Timeframe;
  datasetId?: string;
  dataQualityStatus?: SMCContext['dataQualityStatus'];
}

export interface OrderBlock extends SMCObjectMetadata {
  id: string;
  type: 'bullish' | 'bearish';
  startIndex: number;
  endIndex: number;
  high: number;
  low: number;
  time: number;
  createdAt: number;
  confirmedAt: number;
  lastUpdatedAt: number;
  configVersion: string;
  quality: QualityAssessment;
  strength: number;
  lifecycle: ZoneLifecycle;
  mitigation: number;
  invalidatedAt?: number;
  sourceBreakLevel: number;
  isBreaker: boolean;
  breakerType?: 'bullish' | 'bearish';
  breakerAt?: number;
  isMitigated: boolean;
}

export interface FVG extends SMCObjectMetadata {
  id: string;
  type: 'bullish' | 'bearish';
  index: number;
  time: number;
  createdAt: number;
  sourceCandleTimes: [number, number, number];
  confirmedAt: number;
  lastUpdatedAt: number;
  configVersion: string;
  top: number;
  bottom: number;
  midpoint: number;
  gap: number;
  gapAtr: number;
  filledPercent: number;
  midpointReached: boolean;
  lifecycle: ZoneLifecycle;
  quality: QualityAssessment;
  filled: boolean;
  invalidatedAt?: number;
}

export type LiquidityStatus = 'forming' | 'confirmed' | 'swept' | 'reclaimed' | 'broken_through' | 'expired';
export interface LiquidityZone extends SMCObjectMetadata {
  id: string;
  configVersion: string;
  type: 'above_highs' | 'below_lows';
  time: number;
  createdAt: number;
  confirmedAt: number;
  lastUpdatedAt: number;
  price: number;
  low: number;
  high: number;
  touches: number;
  tolerance: number;
  quality: QualityAssessment;
  strength: number;
  status: LiquidityStatus;
  swept: boolean;
  sweep?: {
    sweptAt: number;
    wickPenetration: number;
    penetrationAtr: number;
    reclaimedAt?: number;
    followThroughAt?: number;
    followThrough: boolean;
  };
}

export interface MarketZone extends SMCObjectMetadata {
  id: string;
  createdAt: number;
  confirmedAt: number;
  lastUpdatedAt: number;
  type: 'premium' | 'equilibrium' | 'discount';
  high: number;
  low: number;
  mid: number;
  currentPrice: number;
  direction: 'bullish' | 'bearish' | 'range';
  anchorTimes: [number, number];
  configVersion: string;
}

function stableId(context: SMCContext, kind: string, time: number, ...prices: number[]): string {
  const pricePart = prices.map((price) => Number(price.toPrecision(12))).join(':');
  return [context.symbol ?? 'unknown', context.timeframe ?? 'unknown', kind, time, pricePart].join('/');
}

function metadata(context: SMCContext): SMCObjectMetadata {
  return { ...(context.symbol ? { symbol: context.symbol } : {}), ...(context.marketType ? { marketType: context.marketType } : {}),
    ...(context.timeframe ? { timeframe: context.timeframe } : {}), ...(context.datasetId ? { datasetId: context.datasetId } : {}),
    ...(context.dataQualityStatus ? { dataQualityStatus: context.dataQualityStatus } : {}) };
}

function validCandles(candles: Candle[]): boolean {
  let previous = -Infinity;
  return candles.every((candle) => {
    const ok = [candle.time, candle.open, candle.high, candle.low, candle.close, candle.volume].every(Number.isFinite)
      && Number.isSafeInteger(candle.time) && candle.time > previous
      && candle.open > 0 && candle.high >= Math.max(candle.open, candle.close, candle.low)
      && candle.low <= Math.min(candle.open, candle.close, candle.high) && candle.volume >= 0;
    previous = candle.time;
    return ok;
  });
}

function clamp(value: number, minimum = 0, maximum = 1): number {
  return Math.max(minimum, Math.min(maximum, value));
}

function quality(components: Record<string, number>, explanation: string): QualityAssessment {
  const values = Object.values(components);
  return { score: values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0, components, explanation };
}

function confirmedSwings(candles: Candle[]) {
  return findSwings(candles, SMC_CONFIG.structureLeft, SMC_CONFIG.structureRight);
}

function displacement(candle: Candle, averageTrueRange: number, direction: 'bullish' | 'bearish'): { rangeAtr: number; bodyAtr: number; closeLocation: number } | null {
  if (!Number.isFinite(averageTrueRange) || averageTrueRange <= 0) return null;
  const range = candle.high - candle.low;
  if (range <= 0) return null;
  const closeLocation = (candle.close - candle.low) / range;
  const directionalClose = direction === 'bullish' ? closeLocation : 1 - closeLocation;
  const bodyAtr = Math.abs(candle.close - candle.open) / averageTrueRange;
  const rangeAtr = range / averageTrueRange;
  if ((direction === 'bullish' && candle.close <= candle.open) || (direction === 'bearish' && candle.close >= candle.open)
    || rangeAtr < SMC_CONFIG.displacementRangeAtr || bodyAtr < SMC_CONFIG.displacementBodyAtr
    || directionalClose < SMC_CONFIG.displacementCloseLocation) return null;
  return { rangeAtr, bodyAtr, closeLocation: directionalClose };
}

function zoneLifecycle(candles: Candle[], startIndex: number, low: number, high: number, direction: 'bullish' | 'bearish') {
  const height = Math.max(high - low, Number.EPSILON);
  let mitigation = 0;
  let invalidatedAt: number | undefined;
  for (let index = startIndex + 1; index < candles.length; index += 1) {
    const candle = candles[index]!;
    if (direction === 'bullish') {
      if (candle.low <= high && candle.high >= low) mitigation = Math.max(mitigation, clamp((high - candle.low) / height));
      if (candle.close < low) { invalidatedAt = candle.time; break; }
    } else {
      if (candle.high >= low && candle.low <= high) mitigation = Math.max(mitigation, clamp((candle.high - low) / height));
      if (candle.close > high) { invalidatedAt = candle.time; break; }
    }
  }
  const expired = candles.length - startIndex > SMC_CONFIG.maxZoneAgeBars;
  const lifecycle: ZoneLifecycle = invalidatedAt !== undefined ? 'invalidated'
    : mitigation >= 1 ? 'mitigated' : mitigation > 0 ? 'partially_mitigated' : expired ? 'expired' : 'active';
  return { lifecycle, mitigation, invalidatedAt };
}

function confirmedBreaker(candles: Candle[], startIndex: number, low: number, high: number, direction: 'bullish' | 'bearish') {
  let invalidatedAt: number | undefined;
  let retestStarted = false;
  for (let index = startIndex + 1; index < candles.length; index += 1) {
    const candle = candles[index]!;
    const invalidated = direction === 'bullish' ? candle.close < low : candle.close > high;
    if (invalidatedAt === undefined) {
      if (invalidated) invalidatedAt = candle.time;
      continue;
    }
    const retestsFromOtherSide = direction === 'bullish' ? candle.high >= low : candle.low <= high;
    if (!retestStarted) {
      if (retestsFromOtherSide) retestStarted = true;
      continue;
    }
    const rejected = direction === 'bullish' ? candle.close < low : candle.close > high;
    if (rejected) return { isBreaker: true, breakerType: direction === 'bullish' ? 'bearish' as const : 'bullish' as const, breakerAt: candle.time };
  }
  return { isBreaker: false as const };
}

/** Detects opposing candles only when an ATR-sized displacement closes through a previously confirmed swing. */
export function detectOrderBlocks(candles: Candle[], context: SMCContext = {}): OrderBlock[] {
  if (candles.length < SMC_CONFIG.atrPeriod + SMC_CONFIG.structureLeft + SMC_CONFIG.structureRight + 2 || !validCandles(candles)) return [];
  const averageTrueRanges = atr(candles, SMC_CONFIG.atrPeriod);
  const result: OrderBlock[] = [];
  const emitted = new Set<string>();
  for (let breakIndex = SMC_CONFIG.atrPeriod + 1; breakIndex < candles.length; breakIndex += 1) {
    const current = candles[breakIndex]!;
    const previous = candles[breakIndex - 1]!;
    const averageTrueRange = averageTrueRanges[breakIndex]!;
    const swings = confirmedSwings(candles.slice(0, breakIndex));
    const priorHigh = swings.highs.at(-1);
    const priorLow = swings.lows.at(-1);
    const breakBuffer = averageTrueRange * SMC_CONFIG.structureBreakBufferAtr;
    const bullDisplacement = displacement(current, averageTrueRange, 'bullish');
    const bearDisplacement = displacement(current, averageTrueRange, 'bearish');
    const bullishBreak = Boolean(priorHigh && previous.close <= priorHigh.value + breakBuffer && current.close > priorHigh.value + breakBuffer);
    const bearishBreak = Boolean(priorLow && previous.close >= priorLow.value - breakBuffer && current.close < priorLow.value - breakBuffer);
    for (const direction of ['bullish', 'bearish'] as const) {
      const breakPoint = direction === 'bullish' ? priorHigh : priorLow;
      const displacementQuality = direction === 'bullish' ? bullDisplacement : bearDisplacement;
      if (!breakPoint || !displacementQuality || (direction === 'bullish' ? !bullishBreak : !bearishBreak)) continue;
      let sourceIndex = -1;
      const searchStart = Math.max(0, breakIndex - SMC_CONFIG.orderBlockSearchBars);
      for (let index = breakIndex - 1; index >= searchStart; index -= 1) {
        const candidate = candles[index]!;
        if ((direction === 'bullish' && candidate.close < candidate.open) || (direction === 'bearish' && candidate.close > candidate.open)) {
          sourceIndex = index;
          break;
        }
      }
      if (sourceIndex < 0) continue;
      const source = candles[sourceIndex]!;
      const id = stableId(context, `ob:${direction}`, source.time, source.low, source.high);
      if (emitted.has(id)) continue;
      emitted.add(id);
      const lifecycle = zoneLifecycle(candles, breakIndex, source.low, source.high, direction);
      const breaker = lifecycle.invalidatedAt === undefined ? { isBreaker: false as const }
        : confirmedBreaker(candles, breakIndex, source.low, source.high, direction);
      const components = {
        displacement: clamp(displacementQuality.bodyAtr / 2),
        structureBreak: clamp(Math.abs(current.close - breakPoint.value) / Math.max(averageTrueRange, Number.EPSILON)),
        closeLocation: displacementQuality.closeLocation,
      };
      const assessment = quality(components, `ATR-normalized displacement closed through confirmed structure; source is the last opposing candle within ${SMC_CONFIG.orderBlockSearchBars} bars.`);
      result.push({ ...metadata(context), id, type: direction, startIndex: sourceIndex, endIndex: breakIndex, high: source.high, low: source.low,
        time: source.time, createdAt: source.time, confirmedAt: current.time, lastUpdatedAt: candles.at(-1)!.time, configVersion: SMC_CONFIG.version,
        quality: assessment, strength: assessment.score, ...lifecycle, sourceBreakLevel: breakPoint.value, ...breaker,
        isMitigated: lifecycle.lifecycle === 'mitigated' });
    }
  }
  return result;
}

/** Three-wick FVGs with ATR filters and point-in-time fill/invalidation state. */
export function detectFVGs(candles: Candle[], context: SMCContext = {}): FVG[] {
  if (candles.length < SMC_CONFIG.atrPeriod + 2 || !validCandles(candles)) return [];
  const averageTrueRanges = atr(candles, SMC_CONFIG.atrPeriod);
  const result: FVG[] = [];
  for (let middleIndex = 1; middleIndex < candles.length - 1; middleIndex += 1) {
    const first = candles[middleIndex - 1]!;
    const middle = candles[middleIndex]!;
    const third = candles[middleIndex + 1]!;
    const averageTrueRange = averageTrueRanges[middleIndex]!;
    if (!Number.isFinite(averageTrueRange) || averageTrueRange <= 0) continue;
    const middleRange = middle.high - middle.low;
    const closeLocation = middleRange > 0 ? (middle.close - middle.low) / middleRange : 0.5;
    const definitions = [
      { direction: 'bullish' as const, exists: third.low > first.high, top: third.low, bottom: first.high, location: closeLocation },
      { direction: 'bearish' as const, exists: third.high < first.low, top: first.low, bottom: third.high, location: 1 - closeLocation },
    ];
    for (const definition of definitions) {
      const gap = definition.top - definition.bottom;
      const minimumGap = Math.max(averageTrueRange * SMC_CONFIG.fvgMinimumGapAtr, context.tickSize ?? 0);
      const bodyAtr = Math.abs(middle.close - middle.open) / averageTrueRange;
      if (!definition.exists || gap < minimumGap || bodyAtr < SMC_CONFIG.fvgMinimumBodyAtr
        || definition.location < SMC_CONFIG.displacementCloseLocation
        || (definition.direction === 'bullish' && middle.close <= middle.open)
        || (definition.direction === 'bearish' && middle.close >= middle.open)) continue;
      let filledPercent = 0;
      let invalidatedAt: number | undefined;
      for (let index = middleIndex + 2; index < candles.length; index += 1) {
        const later = candles[index]!;
        const penetration = definition.direction === 'bullish' ? definition.top - later.low : later.high - definition.bottom;
        filledPercent = Math.max(filledPercent, clamp(penetration / gap));
        if (definition.direction === 'bullish' ? later.close < definition.bottom : later.close > definition.top) {
          invalidatedAt = later.time;
          break;
        }
      }
      const lifecycle: ZoneLifecycle = invalidatedAt !== undefined ? 'invalidated'
        : filledPercent >= 1 ? 'mitigated' : filledPercent > 0 ? 'partially_mitigated' : 'active';
      const gapAtr = gap / averageTrueRange;
      const assessment = quality({ gapAtr: clamp(gapAtr / 0.5), middleBody: clamp(bodyAtr / 2), closeLocation: definition.location },
        'Three-candle wick gap passed ATR-normalized gap, middle-body and directional close-location filters.');
      const top = definition.top;
      const bottom = definition.bottom;
      const expired = candles.length - (middleIndex + 1) > SMC_CONFIG.maxZoneAgeBars;
      const effectiveLifecycle: ZoneLifecycle = lifecycle === 'active' && expired ? 'expired' : lifecycle;
      result.push({ ...metadata(context), id: stableId(context, `fvg:${definition.direction}`, middle.time, bottom, top), type: definition.direction,
        index: middleIndex, time: middle.time, createdAt: middle.time, sourceCandleTimes: [first.time, middle.time, third.time], confirmedAt: third.time,
        lastUpdatedAt: candles.at(-1)!.time, configVersion: SMC_CONFIG.version, top, bottom, midpoint: (top + bottom) / 2,
        gap, gapAtr, filledPercent, midpointReached: filledPercent >= 0.5, lifecycle: effectiveLifecycle, quality: assessment,
        filled: effectiveLifecycle === 'mitigated', invalidatedAt });
    }
  }
  return result;
}

type SwingPoint = { index: number; time: number; confirmationIndex: number; confirmationTime: number; value: number };
function clusterSwings(points: SwingPoint[], tolerance: number) {
  const sorted = [...points].sort((left, right) => left.value - right.value || left.time - right.time);
  const clusters: SwingPoint[][] = [];
  for (const point of sorted) {
    const latest = clusters.at(-1);
    const average = latest ? latest.reduce((sum, item) => sum + item.value, 0) / latest.length : Number.NaN;
    if (latest && Math.abs(point.value - average) <= tolerance) latest.push(point);
    else clusters.push([point]);
  }
  return clusters;
}

/** Cluster confirmed swing points into stable, ATR/tick-tolerant liquidity pools. */
export function detectLiquidityZones(candles: Candle[], lookback = 30, context: SMCContext = {}): LiquidityZone[] {
  if (!Number.isInteger(lookback) || lookback < 1 || !validCandles(candles)) return [];
  const offset = Math.max(0, candles.length - lookback);
  const slice = candles.slice(offset);
  const swings = confirmedSwings(slice);
  const averageTrueRange = atr(slice, SMC_CONFIG.atrPeriod).at(-1);
  const tolerance = Math.max((Number.isFinite(averageTrueRange) ? averageTrueRange! * SMC_CONFIG.liquidityClusterAtr : 0), context.tickSize ?? 0);
  const groups = [
    ...clusterSwings(swings.highs, tolerance).map((points) => ({ type: 'above_highs' as const, points })),
    ...clusterSwings(swings.lows, tolerance).map((points) => ({ type: 'below_lows' as const, points })),
  ];
  return groups.map(({ type, points }) => {
    const low = Math.min(...points.map((point) => point.value));
    const high = Math.max(...points.map((point) => point.value));
    const price = points.reduce((sum, point) => sum + point.value, 0) / points.length;
    const sourceTime = Math.min(...points.map((point) => point.time));
    const confirmedAt = Math.max(...points.map((point) => point.confirmationTime));
    let status: LiquidityStatus = points.length > 1 ? 'confirmed' : 'forming';
    let sweep: LiquidityZone['sweep'];
    for (let index = offset; index < candles.length; index += 1) {
      const candle = candles[index]!;
      if (candle.time <= confirmedAt) continue;
      const penetration = type === 'above_highs' ? candle.high - high : low - candle.low;
      if (penetration <= Math.max(tolerance, 0)) continue;
      const closedBack = type === 'above_highs' ? candle.close <= high : candle.close >= low;
      const next = candles[index + 1];
      const followThrough = Boolean(next && (type === 'above_highs' ? next.close < candle.close : next.close > candle.close));
      sweep = { sweptAt: candle.time, wickPenetration: penetration, penetrationAtr: Number.isFinite(averageTrueRange) && averageTrueRange! > 0 ? penetration / averageTrueRange! : 0,
        ...(closedBack ? { reclaimedAt: candle.time } : {}), ...(followThrough && next ? { followThroughAt: next.time } : {}), followThrough };
      status = closedBack ? 'reclaimed' : 'broken_through';
      break;
    }
    const touches = points.length;
    const components = { touchCount: clamp(touches / 4), confirmation: points.length > 1 ? 1 : 0.5,
      separation: points.length > 1 ? clamp((Math.max(...points.map((point) => point.time)) - sourceTime) / Math.max(1, candles.at(-1)!.time - sourceTime)) : 0 };
    const assessment = quality(components, `${touches} confirmed swing point(s) clustered within ${tolerance.toPrecision(5)} price units.`);
    const lastUpdatedAt = sweep?.reclaimedAt ?? candles.at(-1)!.time;
    return { ...metadata(context), id: stableId(context, `liquidity:${type}`, sourceTime, low, high), configVersion: SMC_CONFIG.version, type, time: sourceTime, createdAt: sourceTime, confirmedAt,
      lastUpdatedAt, price, low, high, touches, tolerance, quality: assessment, strength: assessment.score,
      status, swept: status === 'reclaimed' || status === 'broken_through', ...(sweep ? { sweep } : {}) };
  });
}

/** Potential sweep observations retain penetration/reclaim evidence; follow-through is explicit. */
export function detectLiquiditySweeps(candles: Candle[], context: SMCContext = {}): LiquidityZone[] {
  return detectLiquidityZones(candles, 50, context).filter((zone) => zone.sweep !== undefined)
    .map((zone) => ({ ...zone, strength: clamp(zone.quality.score * 0.7 + Math.min(zone.sweep!.penetrationAtr, 1) * 0.3) }));
}

/** Selects the latest confirmed directional dealing range; returns null when anchors are ambiguous. */
export function calculatePremiumDiscountZones(candles: Candle[], context: SMCContext = {}): MarketZone | null {
  if (candles.length < 2 || !validCandles(candles)) return null;
  const swings = confirmedSwings(candles);
  const latestHigh = swings.highs.at(-1);
  const latestLow = swings.lows.at(-1);
  const previousHigh = swings.highs.at(-2);
  const previousLow = swings.lows.at(-2);
  if (!latestHigh || !latestLow || !previousHigh || !previousLow) return null;
  const bullish = latestHigh.value > previousHigh.value && latestLow.value > previousLow.value;
  const bearish = latestHigh.value < previousHigh.value && latestLow.value < previousLow.value;
  let lowAnchor: SwingPoint;
  let highAnchor: SwingPoint;
  let direction: MarketZone['direction'];
  if (bullish) {
    const anchorLow = [...swings.lows].reverse().find((point) => point.time < latestHigh.time);
    if (!anchorLow) return null;
    lowAnchor = anchorLow;
    highAnchor = latestHigh;
    direction = 'bullish';
  } else if (bearish) {
    const anchorHigh = [...swings.highs].reverse().find((point) => point.time < latestLow.time);
    if (!anchorHigh) return null;
    lowAnchor = latestLow;
    highAnchor = anchorHigh;
    direction = 'bearish';
  } else {
    const recentHighs = swings.highs.slice(-3);
    const recentLows = swings.lows.slice(-3);
    if (recentHighs.length < 2 || recentLows.length < 2) return null;
    highAnchor = recentHighs.reduce((best, point) => point.value > best.value ? point : best);
    lowAnchor = recentLows.reduce((best, point) => point.value < best.value ? point : best);
    direction = 'range';
  }
  const high = Math.max(highAnchor.value, lowAnchor.value);
  const low = Math.min(highAnchor.value, lowAnchor.value);
  const range = high - low;
  if (!Number.isFinite(range) || range <= (context.tickSize ?? 0)) return null;
  const mid = (high + low) / 2;
  const currentPrice = candles.at(-1)!.close;
  const equilibriumHalfWidth = range * SMC_CONFIG.equilibriumHalfWidth;
  const type: MarketZone['type'] = Math.abs(currentPrice - mid) <= equilibriumHalfWidth ? 'equilibrium'
    : currentPrice > mid ? 'premium' : 'discount';
  const createdAt = Math.min(lowAnchor.time, highAnchor.time);
  const confirmedAt = Math.max(lowAnchor.confirmationTime, highAnchor.confirmationTime);
  return { ...metadata(context), id: stableId(context, `dealing-range:${direction}`, createdAt, low, high), createdAt,
    confirmedAt, lastUpdatedAt: candles.at(-1)!.time, type, high, low, mid, currentPrice, direction,
    anchorTimes: [lowAnchor.time, highAnchor.time], configVersion: SMC_CONFIG.version };
}
