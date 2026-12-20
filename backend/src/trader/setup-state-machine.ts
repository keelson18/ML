import { createHash } from 'node:crypto';
import type { LiquidityZone } from '../../../src/lib/smc';
import type { MarketZone } from '../../../src/lib/smc';
import type { StructureEvent } from '../../../src/lib/market-structure';
import type { Candle } from '../../../src/lib/types';

export const SETUP_STATE_MACHINE_VERSION = 'setup-state-machine-1.0.0';

export type SMCSetupType = 'sweep-reversal' | 'continuation-pullback' | 'breakout-retest' | 'range-reversal';
export type SetupEvidenceKind =
  | 'pool_swept' | 'pool_reclaimed' | 'reversal_confirmed'
  | 'trend_aligned' | 'poi_touched' | 'rejection_confirmed'
  | 'breakout_confirmed' | 'retest_held' | 'trigger_confirmed'
  | 'range_boundary_touched' | 'opposing_liquidity_identified';
export type SetupLifecycle = 'waiting' | 'triggered' | 'invalidated' | 'expired';

const orderedEvidence: Record<SMCSetupType, readonly SetupEvidenceKind[]> = {
  'sweep-reversal': ['pool_swept', 'pool_reclaimed', 'reversal_confirmed'],
  'continuation-pullback': ['trend_aligned', 'poi_touched', 'rejection_confirmed'],
  'breakout-retest': ['breakout_confirmed', 'retest_held', 'trigger_confirmed'],
  'range-reversal': ['range_boundary_touched', 'rejection_confirmed', 'opposing_liquidity_identified'],
};

export interface SetupEvidence {
  id: string;
  kind: SetupEvidenceKind;
  candleTime: number;
  price: number;
  detail: string;
}

export interface SetupState {
  id: string;
  version: string;
  type: SMCSetupType;
  symbol: string;
  datasetId: string;
  direction: 'bullish' | 'bearish';
  lifecycle: SetupLifecycle;
  step: number;
  nextEvidence: SetupEvidenceKind | null;
  evidenceIds: string[];
  lastEvidenceTime: number;
  expiresAt: number;
  invalidation: number;
  reason: string;
}

export interface SetupTransition {
  state: SetupState;
  accepted: boolean;
  reason: string;
}

export function startSetup(input: {
  type: SMCSetupType; symbol: string; datasetId: string; direction: SetupState['direction'];
  firstEvidence: SetupEvidence; expiresAt: number; invalidation: number;
}): SetupTransition {
  const expected = orderedEvidence[input.type][0]!;
  const id = `setup-${createHash('sha256').update([SETUP_STATE_MACHINE_VERSION, input.symbol, input.datasetId, input.type, input.direction, input.firstEvidence.id].join(':')).digest('hex').slice(0, 32)}`;
  const invalidInput = !input.symbol.trim() || !input.datasetId.trim() || !input.firstEvidence.id.trim()
    || !Number.isFinite(input.firstEvidence.candleTime) || !Number.isFinite(input.firstEvidence.price)
    || !Number.isFinite(input.expiresAt) || !Number.isFinite(input.invalidation)
    || input.expiresAt < input.firstEvidence.candleTime;
  const state: SetupState = {
    id, version: SETUP_STATE_MACHINE_VERSION, type: input.type, symbol: input.symbol, datasetId: input.datasetId,
    direction: input.direction, lifecycle: 'waiting', step: 0, nextEvidence: expected, evidenceIds: [],
    lastEvidenceTime: Number.NEGATIVE_INFINITY, expiresAt: input.expiresAt,
    invalidation: input.invalidation, reason: invalidInput ? 'Setup input is invalid; symbol, dataset, evidence, expiry and invalidation must be valid.' : `Waiting for ${expected}.`,
  };
  if (invalidInput) {
    return { state: { ...state, lifecycle: 'invalidated', nextEvidence: null }, accepted: false, reason: state.reason };
  }
  return applySetupEvidence(state, input.firstEvidence, input.firstEvidence.candleTime);
}

export function applySetupEvidence(state: SetupState, evidence: SetupEvidence, currentCandle: number): SetupTransition {
  if (state.lifecycle !== 'waiting') return { state, accepted: false, reason: `Setup is already ${state.lifecycle}.` };
  if (currentCandle > state.expiresAt) {
    const expired = { ...state, lifecycle: 'expired' as const, nextEvidence: null, reason: 'Setup expired before the next required evidence arrived.' };
    return { state: expired, accepted: false, reason: expired.reason };
  }
  if (!Number.isFinite(currentCandle) || !Number.isFinite(evidence.candleTime) || !Number.isFinite(evidence.price)
    || evidence.candleTime > currentCandle || evidence.candleTime < state.lastEvidenceTime) {
    return { state, accepted: false, reason: 'Evidence is future-dated or out of chronological order.' };
  }
  if (state.evidenceIds.includes(evidence.id)) return { state, accepted: false, reason: 'Evidence was already applied.' };
  const invalidated = state.direction === 'bullish' ? evidence.price <= state.invalidation : evidence.price >= state.invalidation;
  if (invalidated) {
    const next = { ...state, lifecycle: 'invalidated' as const, nextEvidence: null, reason: 'Price crossed setup invalidation on supplied evidence.' };
    return { state: next, accepted: true, reason: next.reason };
  }
  if (evidence.kind !== state.nextEvidence) return { state, accepted: false, reason: `Expected ${state.nextEvidence}; received ${evidence.kind}.` };
  const step = state.step + 1;
  const nextEvidence = orderedEvidence[state.type][step] ?? null;
  const lifecycle = nextEvidence ? 'waiting' : 'triggered';
  const reason = nextEvidence ? `Accepted ${evidence.kind}; waiting for ${nextEvidence}.` : `All ordered evidence confirmed ${state.type}.`;
  return { state: { ...state, step, nextEvidence, lifecycle, evidenceIds: [...state.evidenceIds, evidence.id], lastEvidenceTime: evidence.candleTime, reason }, accepted: true, reason };
}

export function advanceSetup(state: SetupState, currentCandle: number, price: number): SetupState {
  if (state.lifecycle !== 'waiting') return state;
  if (currentCandle > state.expiresAt) return { ...state, lifecycle: 'expired', nextEvidence: null, reason: 'Setup expired before confirmation.' };
  const invalidated = state.direction === 'bullish' ? price <= state.invalidation : price >= state.invalidation;
  return invalidated ? { ...state, lifecycle: 'invalidated', nextEvidence: null, reason: 'Price crossed setup invalidation.' } : state;
}

export function setupFromLiquiditySweep(input: {
  symbol: string; datasetId: string; timeframeSeconds: number; zone: LiquidityZone;
}): SetupState | null {
  const sweep = input.zone.sweep;
  if (!sweep || sweep.reclaimedAt === undefined || input.zone.status !== 'reclaimed') return null;
  const direction: SetupState['direction'] = input.zone.type === 'above_highs' ? 'bearish' : 'bullish';
  const first = { id: `${input.zone.id}:sweep:${sweep.sweptAt}`, kind: 'pool_swept' as const, candleTime: sweep.sweptAt,
    price: input.zone.price, detail: `Price penetrated ${input.zone.type} by ${sweep.penetrationAtr.toFixed(2)} ATR.` };
  const started = startSetup({ type: 'sweep-reversal', symbol: input.symbol, datasetId: input.datasetId, direction, firstEvidence: first,
    expiresAt: sweep.sweptAt + input.timeframeSeconds * 20, invalidation: direction === 'bearish' ? input.zone.high + input.zone.tolerance : input.zone.low - input.zone.tolerance });
  const reclaimed = applySetupEvidence(started.state, {
    id: `${input.zone.id}:reclaim:${sweep.reclaimedAt}`, kind: 'pool_reclaimed', candleTime: sweep.reclaimedAt,
    price: input.zone.price, detail: 'A closed candle reclaimed the liquidity pool.',
  }, sweep.reclaimedAt);
  if (!reclaimed.accepted || !sweep.followThrough || !sweep.followThroughAt) return reclaimed.state;
  return applySetupEvidence(reclaimed.state, {
    id: `${input.zone.id}:follow-through:${sweep.followThroughAt}`, kind: 'reversal_confirmed', candleTime: sweep.followThroughAt,
    price: input.zone.price, detail: 'The next closed candle moved away from the reclaimed pool.',
  }, sweep.followThroughAt).state;
}

export function setupFromBreakoutRetest(input: {
  symbol: string; datasetId: string; timeframeSeconds: number; direction: SetupState['direction'];
  event: StructureEvent; candles: Candle[]; tolerance: number;
}): SetupState | null {
  const { event } = input;
  if (event.type !== 'BOS' || event.lifecycle !== 'confirmed_break' || event.level === undefined || !Number.isFinite(event.level)) return null;
  const invalidation = event.invalidation ?? (input.direction === 'bullish' ? event.level - input.tolerance : event.level + input.tolerance);
  const started = startSetup({ type: 'breakout-retest', symbol: input.symbol, datasetId: input.datasetId, direction: input.direction,
    firstEvidence: { id: `break:${event.timeframe ?? 'unknown'}:${event.confirmationTime}:${event.level}`, kind: 'breakout_confirmed',
      candleTime: event.confirmationTime, price: event.value, detail: event.description },
    expiresAt: event.confirmationTime + input.timeframeSeconds * 20, invalidation });
  const later = input.candles.filter((candle) => candle.time > event.confirmationTime);
  const retest = later.find((candle) => candle.low <= event.level! + input.tolerance && candle.high >= event.level! - input.tolerance
    && (input.direction === 'bullish' ? candle.close > event.level! : candle.close < event.level!));
  if (!retest) return started.state;
  const retestTime = retest.closeTime ? retest.closeTime / 1000 : retest.time + input.timeframeSeconds;
  const held = applySetupEvidence(started.state, { id: `retest:${event.confirmationTime}:${retest.time}`, kind: 'retest_held',
    candleTime: retestTime, price: retest.close, detail: `Closed candle held the broken level ${event.level}.` }, retestTime);
  const follow = later.find((candle) => candle.time > retest.time
    && (input.direction === 'bullish' ? candle.close > retest.high : candle.close < retest.low));
  if (!follow) return held.state;
  const followTime = follow.closeTime ? follow.closeTime / 1000 : follow.time + input.timeframeSeconds;
  return applySetupEvidence(held.state, { id: `trigger:${event.confirmationTime}:${follow.time}`, kind: 'trigger_confirmed',
    candleTime: followTime, price: follow.close, detail: 'A later close confirmed continuation after the retest.' }, followTime).state;
}

export function setupFromRangeReversal(input: {
  symbol: string; datasetId: string; timeframeSeconds: number; range: MarketZone | null;
  candle: Candle; opposingPools: LiquidityZone[]; atr: number;
}): SetupState | null {
  const { range, candle } = input;
  if (!range || range.direction !== 'range' || !Number.isFinite(input.atr) || input.atr <= 0) return null;
  const tolerance = input.atr * 0.15;
  const bullishTouch = candle.low <= range.low + tolerance && candle.close > range.low + tolerance;
  const bearishTouch = candle.high >= range.high - tolerance && candle.close < range.high - tolerance;
  // A single candle that rejects both boundaries is directionally ambiguous; do not
  // let the bullish-first conditional manufacture a one-sided setup from it.
  if (bullishTouch === bearishTouch) return null;
  const direction: SetupState['direction'] = bullishTouch ? 'bullish' : 'bearish';
  const candleTime = candle.closeTime ? candle.closeTime / 1000 : candle.time + input.timeframeSeconds;
  const touched = startSetup({ type: 'range-reversal', symbol: input.symbol, datasetId: input.datasetId, direction,
    firstEvidence: { id: `range-boundary:${range.id}:${candle.time}`, kind: 'range_boundary_touched', candleTime, price: candle.close,
      detail: `Closed candle rejected the ${direction === 'bullish' ? 'lower' : 'upper'} range boundary.` },
    expiresAt: candleTime + input.timeframeSeconds * 20,
    invalidation: direction === 'bullish' ? range.low - tolerance : range.high + tolerance });
  const rejected = applySetupEvidence(touched.state, { id: `range-rejection:${range.id}:${candle.time}`, kind: 'rejection_confirmed', candleTime,
    price: candle.close, detail: 'Boundary rejection closed back inside the dealing range.' }, candleTime);
  const pool = input.opposingPools.find((zone) => zone.status === 'confirmed'
    && (direction === 'bullish' ? zone.type === 'above_highs' && zone.price > range.mid : zone.type === 'below_lows' && zone.price < range.mid));
  if (!pool) return rejected.state;
  return applySetupEvidence(rejected.state, { id: `range-target-liquidity:${pool.id}`, kind: 'opposing_liquidity_identified', candleTime,
    price: pool.price, detail: `Opposing liquidity pool at ${pool.price} provides a structural objective.` }, candleTime).state;
}

export function setupFromContinuationPoi(input: {
  symbol: string; datasetId: string; timeframeSeconds: number; trendDirection: 'up' | 'down'; trendTime: number;
  candle: Candle; poi: { id: string; low: number; high: number; direction: 'bullish' | 'bearish'; status: string }; atr: number;
}): SetupState | null {
  if (!Number.isFinite(input.atr) || input.atr <= 0 || input.poi.status !== 'active' && input.poi.status !== 'partially_mitigated') return null;
  const direction: SetupState['direction'] = input.trendDirection === 'up' ? 'bullish' : 'bearish';
  if (input.poi.direction !== direction || input.trendTime > input.candle.time + input.timeframeSeconds) return null;
  const candle = input.candle;
  const touched = candle.low <= input.poi.high && candle.high >= input.poi.low;
  const rejected = direction === 'bullish' ? candle.close > input.poi.high && candle.close > candle.open
    : candle.close < input.poi.low && candle.close < candle.open;
  if (!touched || !rejected) return null;
  const candleTime = candle.closeTime ? candle.closeTime / 1000 : candle.time + input.timeframeSeconds;
  const started = startSetup({ type: 'continuation-pullback', symbol: input.symbol, datasetId: input.datasetId, direction,
    firstEvidence: { id: `trend:${input.datasetId}:${input.trendTime}`, kind: 'trend_aligned', candleTime: input.trendTime, price: candle.close,
      detail: `Higher-timeframe trend is ${input.trendDirection}.` },
    expiresAt: candleTime + input.timeframeSeconds * 20,
    invalidation: direction === 'bullish' ? input.poi.low - input.atr * 0.1 : input.poi.high + input.atr * 0.1 });
  const poiEvidence = applySetupEvidence(started.state, { id: `poi:${input.poi.id}:${candle.time}`, kind: 'poi_touched', candleTime,
    price: candle.close, detail: `Closed candle interacted with ${input.poi.id}.` }, candleTime);
  return applySetupEvidence(poiEvidence.state, { id: `rejection:${input.poi.id}:${candle.time}`, kind: 'rejection_confirmed', candleTime,
    price: candle.close, detail: 'Closed candle rejected the POI with trend direction.' }, candleTime).state;
}
