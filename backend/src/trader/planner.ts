// Plans only when the existing analysis engines agree on a closed higher-timeframe trend.
import { createHash } from 'node:crypto';
import type { Candle, Timeframe } from '../../../src/lib/types';
import { analyzeMarketIntelligence } from '../engines/orchestrator';
import type { TradeDecision } from '../engines/decision-engine';
import { liquidityIntelligenceEngine } from '../engines/liquidity-engine';
import type { HtfBias } from './constants';
import { traderConfig } from './config';
import type { PlannerInput, TradePlan } from './types';
import { candleIndex, candleSeconds } from './candle-math';
import { getMarket } from '../../../src/lib/markets';
import { providerSupport, supportsPlanSide } from '../../../src/lib/marketCapabilities';
import { evaluateMarketSession } from './sessions';
import { applySetupEvidence, startSetup } from './setup-state-machine';

export interface PlannerResult {
  plan?: TradePlan;
  bias: HtfBias;
  regime: string;
  keyLevels: number[];
  qualityScore: number;
  reason: string;
}

export function stablePlanId(accountId: string, symbol: string, triggerTimeframe: Timeframe, triggerBar: number): string {
  return `plan-${createHash('sha256').update([accountId, symbol, triggerTimeframe, triggerBar, 'trend-pullback-v1'].join(':')).digest('hex').slice(0, 32)}`;
}

export function detectTrendPullbackSetup(candles: Candle[], zone: { low: number; high: number }, invalidation: number) {
  if (candles.length < 50) return { valid: false, reason: 'The 1h setup needs at least 50 closed candles.' };
  const candle = candles.at(-1)!;
  if (candle.low < invalidation) return { valid: false, reason: 'The latest 1h candle breached setup invalidation.' };
  if (candle.low > zone.high || candle.high < zone.low) return { valid: false, reason: 'The latest 1h candle did not test the higher-timeframe pullback zone.' };
  if (candle.close <= candle.open || candle.close <= zone.high) return { valid: false, reason: 'The latest 1h candle did not close bullishly back above the pullback zone.' };
  return { valid: true, reason: 'A closed 1h candle tested the pullback zone and reclaimed it with a bullish close.', candle };
}

function biasFor(candles: Candle[], symbol: string, timeframe: Timeframe, id: string): HtfBias {
  if (candles.length < 50) return 'unclear';
  const intelligence = analyzeMarketIntelligence({ inputContextId: id, symbol, timeframe, candles });
  const trend = intelligence.context.result.trend;
  if (trend.regime !== 'trending' || !['strong', 'moderate'].includes(trend.strength)) return trend.regime === 'ranging' || trend.regime === 'compression' ? 'range' : 'unclear';
  const momentum = trend.components.momentum.score;
  if (trend.direction === 'up' && momentum !== null && momentum > 0) return 'bull';
  if (trend.direction === 'down' && momentum !== null && momentum < 0) return 'bear';
  return 'unclear';
}

function uniqueLevels(candles: Candle[], symbol: string, timeframe: Timeframe, id: string): number[] {
  const context = { inputContextId: id, symbol, timeframe, candles };
  const structure = analyzeMarketIntelligence(context).structure.result;
  const liquidity = liquidityIntelligenceEngine.analyze(context).result;
  return [...structure.highs, ...structure.lows].map((point) => point.value)
    .concat(liquidity.zones.map((zone) => zone.price))
    .filter((price, index, all) => Number.isFinite(price) && all.indexOf(price) === index)
    .sort((left, right) => left - right);
}

// Share the planner's structure and liquidity levels with the seeded random-entry control.
export function getPlannerPriceLevels(candles: Candle[], symbol: string, timeframe: Timeframe, id: string): number[] {
  return uniqueLevels(candles, symbol, timeframe, id);
}

export function createTradePlan(input: PlannerInput): PlannerResult {
  const market = getMarket(input.symbol);
  if (!market) return { bias: 'unclear', regime: 'uncertain', keyLevels: [], qualityScore: 0, reason: `No plan: ${input.symbol} is not in the instrument registry.` };
  const providerInfo = providerSupport(market);
  if (!providerInfo.supported) return { bias: 'unclear', regime: 'uncertain', keyLevels: [], qualityScore: 0, reason: `No plan: ${providerInfo.reason}` };
  const daily = input.htfCandles['1d'] ?? [];
  const fourHour = input.htfCandles['4h'] ?? [];
  const setupCandles = input.setupCandles;
  const latestSetup = setupCandles.at(-1);
  const latestTrigger = input.triggerCandles.at(-1);
  if (!latestSetup || !latestTrigger) {
    return { bias: 'unclear', regime: 'uncertain', keyLevels: [], qualityScore: 0, reason: 'No plan: closed 1h setup and 15m confirmation history are both required.' };
  }
  const setupClose = latestSetup.closeTime ?? latestSetup.time + candleSeconds(traderConfig.SETUP_TIMEFRAME, latestSetup.time);
  const triggerClose = latestTrigger.closeTime ?? latestTrigger.time + candleSeconds(traderConfig.TRIGGER_TIMEFRAMES[0] as Timeframe, latestTrigger.time);
  // Historical planning evaluates market hours at the latest closed trigger candle, not now.
  const session = evaluateMarketSession(market, triggerClose * 1000);
  if (!session.allowed) return { bias: 'unclear', regime: 'uncertain', keyLevels: [], qualityScore: 0, reason: `No plan: ${session.reason}` };
  const dailyClose = daily.at(-1) && (daily.at(-1)!.closeTime ?? daily.at(-1)!.time + candleSeconds('1d', daily.at(-1)!.time));
  const fourHourClose = fourHour.at(-1) && (fourHour.at(-1)!.closeTime ?? fourHour.at(-1)!.time + candleSeconds('4h', fourHour.at(-1)!.time));
  if (setupClose > triggerClose || dailyClose === undefined || dailyClose > setupClose || fourHourClose === undefined || fourHourClose > setupClose) {
    return { bias: 'unclear', regime: 'uncertain', keyLevels: [], qualityScore: 0, reason: 'No plan: timeframe snapshots are incomplete or not chronologically aligned.' };
  }
  const dailyBias = biasFor(daily, input.symbol, '1d', `${input.datasetId}:1d`);
  const fourHourBias = biasFor(fourHour, input.symbol, '4h', `${input.datasetId}:4h`);
  const bias: HtfBias = dailyBias === fourHourBias ? dailyBias : 'unclear';
  const latest = fourHour.at(-1);
  const levels = uniqueLevels(fourHour, input.symbol, '4h', `${input.datasetId}:levels`);
  const current = latest?.close;
  const longEligible = supportsPlanSide(market, 'long');
  const shortEligible = supportsPlanSide(market, 'short');
  const supported = (bias === 'bull' && longEligible) || (bias === 'bear' && shortEligible);
  const keyLevels = current === undefined ? [] : levels.filter((level) => level < current).slice(-5);
  if (!supported || !latest || !Number.isFinite(current) || keyLevels.length === 0) {
    const unsupportedSide = bias === 'bear' && !shortEligible;
    return {
      bias, regime: 'uncertain', keyLevels, qualityScore: 0,
      reason: bias === 'unclear' ? 'No plan: higher-timeframe bias is unclear or disagrees.'
        : unsupportedSide ? `No plan: ${market.symbol} is long-only for USD spot paper accounts and short entries are disabled.`
          : 'No plan: no eligible trend-pullback support level.',
    };
  }
  const currentPrice = current as number;
  const triggerTimeframe = input.triggerTimeframe ?? traderConfig.TRIGGER_TIMEFRAMES[0] as Timeframe;
  if (triggerTimeframe !== traderConfig.TRIGGER_TIMEFRAMES[0]) {
    return { bias, regime: 'uncertain', keyLevels, qualityScore: 0, reason: 'No plan: this setup is validated only for its configured 15m confirmation timeframe.' };
  }
  const lastTriggerBar = candleIndex(triggerTimeframe, input.triggerCandles.at(-1)?.time ?? latest.time);
  const planId = stablePlanId(input.accountId, input.symbol, triggerTimeframe, lastTriggerBar);

  const analysis = analyzeMarketIntelligence({ inputContextId: `${input.datasetId}:4h`, symbol: input.symbol, timeframe: '4h', candles: fourHour });
  const atr = analysis.indicators.result.latest.atr;
  const support = keyLevels.at(-1);
  if (!atr || atr <= 0 || support === undefined || currentPrice - support > atr * 3) {
    return { bias, regime: analysis.regime.result.regime, keyLevels, qualityScore: 0, reason: 'No plan: price is too far from a valid support level.' };
  }

  const entryZone = { low: support - atr * 0.25, high: support + atr * 0.25 };
  // Backtests can vary the support-based ATR stop; live callers retain the existing 1 ATR default.
  const stopAtrMultiple = input.stopAtrMultiple ?? 1;
  const targetR = Math.max(traderConfig.MIN_RR, input.targetR ?? traderConfig.MIN_RR);
  const invalidation = support - atr * stopAtrMultiple;
  const setupBias = biasFor(setupCandles, input.symbol, traderConfig.SETUP_TIMEFRAME, `${input.datasetId}:setup-1h`);
  if (setupBias !== 'bull') {
    return { bias, regime: analysis.regime.result.regime, keyLevels, qualityScore: 0, reason: 'No plan: 1h setup structure and momentum are not bullish.' };
  }
  const setup = detectTrendPullbackSetup(setupCandles, entryZone, invalidation);
  if (!setup.valid) return { bias, regime: analysis.regime.result.regime, keyLevels, qualityScore: 0, reason: `No plan: ${setup.reason}` };
  const alignedContextTime = Math.max(dailyClose!, fourHourClose!);
  const setupCloseTime = latestSetup.closeTime ?? latestSetup.time + candleSeconds(traderConfig.SETUP_TIMEFRAME, latestSetup.time);
  const setupStateStart = startSetup({
    type: 'continuation-pullback', symbol: input.symbol, datasetId: input.datasetId, direction: 'bullish',
    firstEvidence: { id: `trend:${input.datasetId}:${alignedContextTime}`, kind: 'trend_aligned', candleTime: alignedContextTime, price: currentPrice, detail: 'Daily and four-hour trend bias aligned.' },
    expiresAt: (latestTrigger.closeTime ?? latestTrigger.time + candleSeconds(triggerTimeframe, latestTrigger.time))
      + traderConfig.PLAN_EXPIRY_BARS * candleSeconds(triggerTimeframe, latestTrigger.time),
    invalidation,
  });
  const poiEvidence = applySetupEvidence(setupStateStart.state, {
    id: `poi:${input.datasetId}:${support}:${latestSetup.time}`, kind: 'poi_touched', candleTime: setupCloseTime,
    price: latestSetup.close, detail: `Closed 1h candle interacted with support POI ${support}.`,
  }, setupCloseTime);
  const setupEvidence = applySetupEvidence(poiEvidence.state, {
    id: `rejection:${input.datasetId}:${latestSetup.time}`, kind: 'rejection_confirmed', candleTime: setupCloseTime,
    price: latestSetup.close, detail: setup.reason,
  }, setupCloseTime);
  if (setupStateStart.state.lifecycle !== 'waiting' || !poiEvidence.accepted || !setupEvidence.accepted || setupEvidence.state.lifecycle !== 'triggered') {
    return { bias, regime: analysis.regime.result.regime, keyLevels, qualityScore: 0, reason: `No plan: continuation-pullback lifecycle did not confirm (${setupEvidence.reason}).` };
  }
  const entryReference = Math.max(entryZone.high, latestSetup.high);
  const risk = entryReference - invalidation;
  // Derive the initial objective from the same explicit levels/volatility used by the decision engines.
  const resistance = levels.find((level) => level > entryReference + risk * targetR);
  const targetPrice = resistance ?? entryReference + risk * targetR;
  const decisionLevels: Pick<TradeDecision, 'entryZone' | 'invalidation' | 'targets' | 'strategy'> = {
    entryZone: { low: entryZone.low, high: entryZone.high },
    invalidation,
    targets: [{ price: targetPrice }],
    strategy: 'trend-pullback',
  };
  const decisionStop = decisionLevels.invalidation ?? invalidation;
  const decisionTarget = decisionLevels.targets?.[0]?.price ?? targetPrice;
  const rr = Math.abs(decisionTarget - entryReference) / Math.abs(entryReference - decisionStop);
  const signalAgreement = analysis.strategy.result.signals.some((signal) => signal.side === 'buy');
  const qualityScore = Math.min(1, analysis.structure.result.trendStrength * 0.6 + (signalAgreement ? 0.2 : 0) + Math.min(0.2, analysis.liquidity.result.observedCount / 50));
  const grade = qualityScore >= 0.7 ? 'A' : 'B';
  if (rr < targetR || !traderConfig.ALLOWED_GRADES.includes(grade)) {
    return { bias, regime: analysis.regime.result.regime, keyLevels, qualityScore, reason: rr < targetR ? `No plan: risk/reward ${rr.toFixed(2)} is below ${targetR}.` : `No plan: grade ${grade} is not allowed.` };
  }

  const engineVersions = Object.fromEntries([
    ['market-context', analysis.context.engineVersion], ['trend-config', analysis.context.result.trend.configVersion], ['market-regime', analysis.regime.engineVersion],
    ['market-structure', analysis.structure.engineVersion], ['liquidity-intelligence', analysis.liquidity.engineVersion],
    ['1h-setup', 'trend-pullback-1h-v1'],
    ['setup-state-machine', setupEvidence.state.version],
    ['pattern-intelligence', analysis.patterns.engineVersion], ['indicator-intelligence', analysis.indicators.engineVersion],
    ['strategy-intelligence', analysis.strategy.engineVersion],
  ]);
  // Reuse one timestamp so historical artifacts and live plan metadata stay internally consistent.
  const planTimestamp = new Date(input.asOf ?? Date.now()).toISOString();
  const plan: TradePlan = {
    id: planId, accountId: input.accountId, symbol: input.symbol, side: 'long', setupType: 'trend-pullback', htfBias: bias,
    zone: entryZone, trigger: { kind: 'close_above_level', level: latestSetup.high }, triggerTimeframe,
    invalidation, thesisInvalidation: support, targets: [{ price: targetPrice, fractionOfPosition: 1 }],
    minRR: targetR, createdAtBar: lastTriggerBar,
    expiresAtBar: lastTriggerBar + Math.min(traderConfig.PLAN_EXPIRY_BARS,
      Math.ceil(traderConfig.SETUP_EXPIRY_BARS * candleSeconds(traderConfig.SETUP_TIMEFRAME, latestSetup.time) / candleSeconds(triggerTimeframe, latestTrigger.time))),
    thesis: `${input.symbol} has aligned bullish 1d and 4h context, a bullish 1h reclaim of ${support}, and awaits a 15m close above ${latestSetup.high}.`,
    falsification: `A closed 4h candle below ${invalidation} invalidates the bullish pullback thesis.`, grade, status: 'WATCHING',
    activeEventIds: setupEvidence.state.evidenceIds,
    contextSnapshot: { currentPrice, support, atr, rr, qualityScore, setupTime: latestSetup.time, setupHigh: latestSetup.high, setupLow: latestSetup.low, triggerLevel: latestSetup.high,
      setupLifecycle: setupEvidence.state.lifecycle, setupStateVersion: setupEvidence.state.version, setupStateId: setupEvidence.state.id, setupEvidenceCount: setupEvidence.state.evidenceIds.length }, engineVersions, datasetId: input.datasetId,
    createdAt: planTimestamp, updatedAt: planTimestamp,
  };
  return { plan, bias, regime: analysis.regime.result.regime, keyLevels, qualityScore, reason: 'Plan created: aligned bullish trend, pullback level, and risk/reward gate passed.' };
}

export function rankPlannerResults(results: PlannerResult[]): PlannerResult[] {
  return results.sort((left, right) => right.qualityScore - left.qualityScore).slice(0, traderConfig.WATCHLIST_MAX_SIZE);
}
