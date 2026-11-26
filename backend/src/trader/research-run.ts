import { createHash } from 'node:crypto';
import type { Candle, Timeframe } from '../../../src/lib/types';
import { candleSeconds } from './candle-math';
import { replayClosedCandles, ReplayCancelledError, type ReplayResult } from './replay';
import { createTradePlan, getPlannerPriceLevels } from './planner';
import { traderConfig } from './config';
import { seededRandomEntryRuns } from './research';
import { getMarket } from '../../../src/lib/markets';
import { supportsPlanSide } from '../../../src/lib/marketCapabilities';
import { evaluateMarketSession } from './sessions';
import { reducePaperPosition, simulatePaperOrder, type PaperAccountState } from '../engines/paper-execution';
import { analyzeMarketIntelligence } from '../engines/orchestrator';

export interface ResearchSeriesSnapshot {
  timeframe: Timeframe;
  provider: string;
  dataVersion: string;
  fetchedAt: number;
  candles: Candle[];
}

export interface ResearchRunInput {
  symbol: string;
  triggerTimeframe: Timeframe;
  series: ResearchSeriesSnapshot[];
  trainingEndIndex: number;
  testStartIndex: number;
  experimentCreatedAt: string;
  feeRate: number;
  slippageRate: number;
  codeRevision: string;
  // Optional run controls align historical exploratory baselines with the selected paper settings.
  initialEquity?: number;
  riskPercent?: number;
  stopAtrMultiple?: number;
  targetR?: number;
  trailingStopEnabled?: boolean;
  timeStopBars?: number;
  shouldCancel?: () => boolean;
  /** Test-only override; production uses the server-configured seeded baseline run count. */
  randomRuns?: number;
}

export interface ResearchRunArtifact {
  pipelineVersion: string;
  symbol: string;
  triggerTimeframe: Timeframe;
  datasetId: string;
  datasetVersions: Array<{ timeframe: Timeframe; provider: string; dataVersion: string; fetchedAt: number }>;
  codeRevision: string;
  strategyVersion: string;
  engineVersions: Record<string, string>;
  configHash: string;
  split: { trainingEndIndex: number; testStartIndex: number; trainingEndTime: number; testStartTime: number; testEndTime: number };
  costs: { feeRate: number; slippageRate: number };
  metrics: { barsProcessed: number; tradeCount: number; expectancyR: number | null; profitFactor: number | null; maxDrawdownR: number; netR: number; testDays: number; netReturnPct: number | null; maxDrawdownPct: number | null; balanceDrawdownPct: number; finalBalance: number; finalEquity: number | null; openPositionCount: number };
  baselines: { buyAndHoldReturnPct: number | null; buyAndHoldMaxDrawdownPct: number | null; randomEntryReturnPct: number | null; randomEntryMaxDrawdownPct: number | null; randomEntryPositionsPerRun: number | null; randomRuns: number };
  validation: { passed: boolean; promotionEligible: boolean; reasons: string[] };
  replay: Pick<ReplayResult, 'trades' | 'openPositions' | 'equityCurve' | 'finalPlans'>;
  snapshot: Array<{ timeframe: Timeframe; candles: Candle[] }>;
}

const PIPELINE_VERSION = 'chronological-paper-replay-v2';

function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function summarize(result: ReplayResult, testStartIndex: number, bars: Candle[], timeframe: Timeframe, startingBalance = traderConfig.TRADER_STARTING_EQUITY) {
  const trades = result.trades;
  const rs = trades.map((trade) => trade.rMultipleAfterCosts).filter(Number.isFinite);
  const winners = rs.filter((value) => value > 0).reduce((sum, value) => sum + value, 0);
  const losers = Math.abs(rs.filter((value) => value < 0).reduce((sum, value) => sum + value, 0));
  let cumulative = 0;
  let peak = 0;
  let maxDrawdownR = 0;
  for (const value of rs) {
    cumulative += value;
    peak = Math.max(peak, cumulative);
    maxDrawdownR = Math.max(maxDrawdownR, peak - cumulative);
  }
  const testStart = bars[testStartIndex]?.time;
  const lastBar = bars.at(-1);
  const testEnd = lastBar ? lastBar.time + candleSeconds(timeframe, lastBar.time) : undefined;
  const testDays = testStart !== undefined && testEnd !== undefined ? Math.max(0, (testEnd - testStart) / 86_400) : 0;
  const testEquity = result.equityCurve.filter((point) => point.barIndex >= testStartIndex);
  const equityComplete = testEquity.length > 0 && testEquity.every((point) => point.equity !== null);
  const initialEquity = testEquity[0]?.equity ?? null;
  const finalEquity = testEquity.at(-1)?.equity ?? null;
  const equityPoints = equityComplete ? [initialEquity!, ...testEquity.map((point) => point.equity!)] : [];
  let equityPeak = initialEquity ?? 0;
  let maxDrawdownPct = 0;
  for (const value of equityPoints) {
    equityPeak = Math.max(equityPeak, value);
    if (equityPeak > 0) maxDrawdownPct = Math.max(maxDrawdownPct, (equityPeak - value) / equityPeak * 100);
  }
  const balanceValues = testEquity.map((point) => point.balance);
  let balancePeak = startingBalance;
  let balanceDrawdownPct = 0;
  for (const value of balanceValues) {
    balancePeak = Math.max(balancePeak, value);
    if (balancePeak > 0) balanceDrawdownPct = Math.max(balanceDrawdownPct, (balancePeak - value) / balancePeak * 100);
  }
  return {
    barsProcessed: bars.length - testStartIndex,
    tradeCount: rs.length,
    expectancyR: rs.length ? rs.reduce((sum, value) => sum + value, 0) / rs.length : null,
    profitFactor: losers > 0 ? winners / losers : null,
    maxDrawdownR,
    netR: rs.reduce((sum, value) => sum + value, 0),
    testDays,
    netReturnPct: initialEquity !== null && finalEquity !== null && initialEquity > 0 ? (finalEquity / initialEquity - 1) * 100 : null,
    maxDrawdownPct: equityComplete ? maxDrawdownPct : null,
    balanceDrawdownPct,
    finalBalance: testEquity.at(-1)?.balance ?? startingBalance,
    finalEquity: equityComplete ? finalEquity : null,
    openPositionCount: result.openPositions.length,
  };
}

// Randomize only the entry time; retain the planner's support, ATR stop, and resistance/minimum-R target rules.
function randomEntryPlan(input: { symbol: string; timeframe: Timeframe; history: Candle[]; higherTimeframeHistory: Candle[]; barIndex: number; datasetId: string;
  stopAtrMultiple?: number; targetR?: number }) {
  const candle = input.history.at(-1);
  const market = getMarket(input.symbol);
  if (!candle || input.higherTimeframeHistory.length < 50 || !market?.isActive || !supportsPlanSide(market, 'long')) return null;
  const intelligence = analyzeMarketIntelligence({ inputContextId: `${input.datasetId}:random:${input.barIndex}:4h`,
    symbol: input.symbol, timeframe: '4h', candles: input.higherTimeframeHistory });
  const atrValue = intelligence.indicators.result.latest.atr;
  if (!Number.isFinite(atrValue) || !atrValue || atrValue <= 0) return null;
  const levels = getPlannerPriceLevels(input.higherTimeframeHistory, input.symbol, '4h', `${input.datasetId}:random:${input.barIndex}:levels`);
  const support = levels.filter((level) => level < candle.close).slice(-5).at(-1);
  if (support === undefined || candle.close - support > atrValue * 3) return null;
  const invalidation = support - atrValue * (input.stopAtrMultiple ?? 1);
  const triggerPrice = candle.close + Math.max(atrValue * 0.05, candle.close * 0.0001);
  const riskDistance = triggerPrice - invalidation;
  const targetR = input.targetR ?? traderConfig.MIN_RR;
  const resistance = levels.find((level) => level > triggerPrice + riskDistance * targetR);
  const targetPrice = resistance ?? triggerPrice + riskDistance * targetR;
  return {
    id: `random-${hash([input.datasetId, input.symbol, input.timeframe, input.barIndex]).slice(0, 32)}`,
    accountId: `research:${input.datasetId}`, symbol: input.symbol, side: 'long' as const,
    setupType: 'trend-pullback' as const, htfBias: 'bull' as const,
    zone: { low: triggerPrice, high: triggerPrice },
    trigger: { kind: 'close_above_level' as const, level: triggerPrice },
    triggerTimeframe: input.timeframe, invalidation,
    targets: [{ price: targetPrice, fractionOfPosition: 1 }],
    minRR: targetR, expiresAtBar: input.barIndex + traderConfig.PLAN_EXPIRY_BARS,
    createdAtBar: input.barIndex, thesis: 'Seeded random entry using the shared paper exit and risk engine.',
    falsification: 'The configured stop is touched.', grade: 'A' as const, status: 'ARMED' as const,
    contextSnapshot: {}, engineVersions: { planner: 'seeded-random-entry-v1' }, datasetId: input.datasetId,
    createdAt: new Date(candle.time * 1000).toISOString(), updatedAt: new Date(candle.time * 1000).toISOString(),
  };
}

// Buy-and-hold uses the full initial paper balance, charges entry and liquidation costs, and marks every test close.
function buyAndHoldBaseline(input: { bars: Candle[]; startIndex: number; feeRate: number; slippageRate: number; initialEquity?: number }) {
  const entry = input.bars[input.startIndex + 2];
  const last = input.bars.at(-1);
  if (!entry || !last) return null;
  const startingCash = input.initialEquity ?? traderConfig.TRADER_STARTING_EQUITY;
  const quantity = startingCash / (entry.open * (1 + input.slippageRate) * (1 + input.feeRate)) * (1 - 1e-12);
  let account: PaperAccountState = { accountId: 'research:buy-and-hold', cash: startingCash, positions: [], trades: [] };
  const opened = simulatePaperOrder(account, { orderId: 'buy-and-hold', positionId: 'buy-and-hold', decisionId: 'buy-and-hold',
    assetId: 'research', symbol: 'BUYHOLD', decision: { decision: 'BUY', entry: entry.open, invalidation: entry.open * 0.5 },
    riskApproved: true, portfolioApproved: true, quantity, requestedPrice: entry.open, feeRate: input.feeRate,
    slippageRate: input.slippageRate, executionVersion: 'paper-simulator-1.0.0' });
  if (!opened.accepted) return null;
  account = opened.account;
  let peak = startingCash;
  let maxDrawdownPct = 0;
  let finalEquity = startingCash;
  for (let index = input.startIndex + 2; index < input.bars.length; index += 1) {
    const candle = input.bars[index]!;
    const position = account.positions.find((candidate) => candidate.status === 'open');
    if (!position) break;
    finalEquity = account.cash + position.quantity * candle.close * (1 - input.slippageRate) * (1 - input.feeRate);
    peak = Math.max(peak, finalEquity);
    maxDrawdownPct = Math.max(maxDrawdownPct, (peak - finalEquity) / peak * 100);
    if (index === input.bars.length - 1) {
      const closed = reducePaperPosition(account, position.id, position.quantity, candle.close, input.feeRate,
        'paper-simulator-1.0.0', 'buy-and-hold-exit', new Date(candle.time * 1000).toISOString(), 'buy-and-hold-end', candle, input.slippageRate);
      if (!('error' in closed)) { account = closed.account; finalEquity = account.cash; }
    }
  }
  return { returnPct: (finalEquity / startingCash - 1) * 100, maxDrawdownPct };
}

/** Runs the fixed, versioned paper planner against a provider candle snapshot; it accepts no caller results. */
export function runResearchReplay(input: ResearchRunInput): ResearchRunArtifact {
  const trigger = input.series.find((series) => series.timeframe === input.triggerTimeframe);
  const daily = input.series.find((series) => series.timeframe === '1d');
  const fourHour = input.series.find((series) => series.timeframe === '4h');
  const setup = input.series.find((series) => series.timeframe === traderConfig.SETUP_TIMEFRAME);
  if (!trigger || !daily || !fourHour || !setup) throw new Error('Research requires provider data for the 1h setup, 15m trigger, 4h, and 1d timeframes.');
  if (input.series.some((series) => series.candles.length === 0 || !series.provider || !series.dataVersion)) throw new Error('Research dataset provenance is incomplete.');
  if (new Set(input.series.map((series) => series.timeframe)).size !== input.series.length) throw new Error('Research dataset contains duplicate timeframe series.');
  if (new Set(input.series.map((series) => series.provider)).size !== 1) throw new Error('Research timeframe series must come from one provider.');
  for (const series of input.series) {
    for (let index = 0; index < series.candles.length; index += 1) {
      const candle = series.candles[index]!;
      if (![candle.time, candle.open, candle.high, candle.low, candle.close, candle.volume].every(Number.isFinite)
        || candle.close <= 0 || candle.high < Math.max(candle.open, candle.close) || candle.low > Math.min(candle.open, candle.close)
        || (index > 0 && candle.time <= series.candles[index - 1]!.time)) {
        throw new Error(`Research ${series.timeframe} candles are invalid or not strictly chronological.`);
      }
    }
  }
  const bars = trigger.candles;
  const randomRuns = input.randomRuns ?? traderConfig.MIN_RANDOM_BASELINE_RUNS;
  if (!Number.isInteger(randomRuns) || randomRuns < 1 || randomRuns > 10_000) throw new Error('Random baseline run count must be an integer from 1 to 10,000.');
  if (!Number.isInteger(input.trainingEndIndex) || !Number.isInteger(input.testStartIndex)
    || input.trainingEndIndex < 1 || input.testStartIndex <= input.trainingEndIndex || input.testStartIndex >= bars.length) {
    throw new Error('Research training and untouched test boundaries are invalid.');
  }
  if (![input.feeRate, input.slippageRate].every((rate) => Number.isFinite(rate) && rate >= 0 && rate < 1)) throw new Error('Research costs are invalid.');
  if (!input.codeRevision || input.codeRevision === 'unknown') throw new Error('A source revision is required to reproduce research runs.');

  const datasetVersions = input.series.map(({ timeframe, provider, dataVersion, fetchedAt }) => ({ timeframe, provider, dataVersion, fetchedAt }))
    .sort((left, right) => left.timeframe.localeCompare(right.timeframe));
  const datasetId = `research:${hash(input.series.map(({ timeframe, provider, candles }) => ({ timeframe, provider, candles })))}`;
  const engineVersions: Record<string, string> = {};
  const plannerAt = (allowedFrom: number, allowedThrough: number) => {
    const evaluatedSetups = new Set<string>();
    return (history: Candle[], index: number) => {
      if (index < allowedFrom || index > allowedThrough) return [];
      const triggerBar = history.at(-1)!;
      const triggerCloseMs = (triggerBar.time + candleSeconds(input.triggerTimeframe, triggerBar.time)) * 1000;
      const throughClosed = (series: ResearchSeriesSnapshot) => series.candles.filter((candle) =>
        (candle.time + candleSeconds(series.timeframe, candle.time)) * 1000 <= triggerCloseMs);
      const latestSetup = throughClosed(setup).at(-1);
      const latestDaily = throughClosed(daily).at(-1);
      const latestFourHour = throughClosed(fourHour).at(-1);
      if (!latestSetup || !latestDaily || !latestFourHour) return [];
      const setupKey = `${latestDaily.time}:${latestFourHour.time}:${latestSetup.time}`;
      if (evaluatedSetups.has(setupKey)) return [];
      evaluatedSetups.add(setupKey);
      const result = createTradePlan({
        accountId: `research:${datasetId}`,
        symbol: input.symbol,
        triggerTimeframe: input.triggerTimeframe,
        triggerCandles: history,
        htfCandles: { '1d': throughClosed(daily), '4h': throughClosed(fourHour) },
        setupCandles: throughClosed(setup),
        datasetId,
        stopAtrMultiple: input.stopAtrMultiple,
        targetR: input.targetR,
      });
      if (!result.plan) return [];
      Object.assign(engineVersions, result.plan.engineVersions);
      const deterministicTime = new Date(triggerBar.time * 1000).toISOString();
      return [{ ...result.plan, createdAt: deterministicTime, updatedAt: deterministicTime,
        createdAtBar: index, expiresAtBar: Math.min(result.plan.expiresAtBar, index + traderConfig.PLAN_EXPIRY_BARS) }];
    };
  };
  const replayOptions = { symbol: input.symbol, timeframe: input.triggerTimeframe, datasetId,
    config: { feeRate: input.feeRate, slippageRate: input.slippageRate, initialEquity: input.initialEquity,
      riskPercent: input.riskPercent, stopAtrMultiple: input.stopAtrMultiple, targetR: input.targetR,
      trailingStopEnabled: input.trailingStopEnabled, timeStopBars: input.timeStopBars }, shadowMode: false as const };
  const replay = replayClosedCandles({
    ...replayOptions,
    candles: bars,
    plansAt: plannerAt(input.testStartIndex, bars.length - 1),
  });
  const metrics = summarize(replay, input.testStartIndex, bars, input.triggerTimeframe, input.initialEquity);
  const buyAndHold = buyAndHoldBaseline({ bars, startIndex: input.testStartIndex,
    feeRate: input.feeRate, slippageRate: input.slippageRate, initialEquity: input.initialEquity });
  const market = getMarket(input.symbol);
  const lastRandomStart = bars.length - 3;
  const eligibleRandomIndices = market ? Array.from({ length: Math.max(0, lastRandomStart - input.testStartIndex + 1) }, (_, offset) => input.testStartIndex + offset)
    .filter((index) => {
      const candle = bars[index]!;
      return evaluateMarketSession(market, (candle.time + candleSeconds(input.triggerTimeframe, candle.time)) * 1000).allowed;
    }) : [];
  const randomCandidateCount = eligibleRandomIndices.length;
  const randomMetrics: Array<{ netReturnPct: number; maxDrawdownPct: number; positions: number }> = [];
  let randomBaselineComplete = randomCandidateCount > 0;
  if (randomCandidateCount > 0) {
    const picks = seededRandomEntryRuns({ candleCount: randomCandidateCount, entriesPerRun: 1,
      runs: randomRuns, seed: traderConfig.RESEARCH_RANDOM_SEED });
    const higherTimeframe = input.series.find((series) => series.timeframe === '4h')!;
    for (const [runIndex, [relativeIndex]] of picks.entries()) {
      if (input.shouldCancel?.()) throw new ReplayCancelledError();
      const randomIndex = eligibleRandomIndices[relativeIndex!]!;
      const randomTrigger = bars[randomIndex]!;
      const randomCloseMs = (randomTrigger.time + candleSeconds(input.triggerTimeframe, randomTrigger.time)) * 1000;
      const higherTimeframeHistory = higherTimeframe.candles.filter((candle) =>
        (candle.time + candleSeconds('4h', candle.time)) * 1000 <= randomCloseMs);
      const randomReplay = replayClosedCandles({
        ...replayOptions, datasetId: `${datasetId}:random:${runIndex}`, candles: bars,
        plansAt: (history, index) => {
          if (index !== randomIndex) return [];
          const candidate = randomEntryPlan({ symbol: input.symbol, timeframe: input.triggerTimeframe,
            history, higherTimeframeHistory, barIndex: index, datasetId,
            stopAtrMultiple: input.stopAtrMultiple, targetR: input.targetR });
          return candidate ? [candidate] : [];
        },
      });
      const result = summarize(randomReplay, input.testStartIndex, bars, input.triggerTimeframe, input.initialEquity);
      if (result.netReturnPct === null || result.maxDrawdownPct === null) {
        randomBaselineComplete = false;
        continue;
      }
      randomMetrics.push({ netReturnPct: result.netReturnPct, maxDrawdownPct: result.maxDrawdownPct,
        positions: randomReplay.trades.length + randomReplay.openPositions.length });
    }
  }
  const randomEntryPositionsPerRun = randomBaselineComplete && randomMetrics.length === randomRuns
    && randomMetrics.some((result) => result.positions > 0)
    ? randomMetrics.reduce((sum, result) => sum + result.positions, 0) / randomMetrics.length : null;
  const randomEntryReturnPct = randomEntryPositionsPerRun !== null
    ? randomMetrics.reduce((sum, result) => sum + result.netReturnPct, 0) / randomMetrics.length : null;
  const randomEntryMaxDrawdownPct = randomEntryPositionsPerRun !== null
    ? randomMetrics.reduce((sum, result) => sum + result.maxDrawdownPct, 0) / randomMetrics.length : null;
  const experimentCreated = Date.parse(input.experimentCreatedAt);
  const trainingEndBar = bars[input.trainingEndIndex];
  const trainingEndTime = trainingEndBar ? trainingEndBar.time + candleSeconds(input.triggerTimeframe, trainingEndBar.time) : undefined;
  const testStartTime = bars[input.testStartIndex]?.time;
  const lastBar = bars.at(-1);
  const testEndTime = lastBar ? lastBar.time + candleSeconds(input.triggerTimeframe, lastBar.time) : undefined;
  if (!Number.isFinite(experimentCreated) || trainingEndTime === undefined || testStartTime === undefined || testEndTime === undefined) throw new Error('Research experiment dates are invalid.');
  const reasons = [
    ...(trainingEndTime > testStartTime ? ['Training and test periods overlap.'] : []),
    ...(testStartTime * 1000 <= experimentCreated ? ['The untouched test period predates experiment registration and is historical, not forward evidence.'] : []),
    ...(metrics.tradeCount < traderConfig.MIN_FORWARD_TRADES ? [`Test trade count is below ${traderConfig.MIN_FORWARD_TRADES}.`] : []),
    ...(metrics.testDays < traderConfig.MIN_FORWARD_DAYS ? [`Test period is shorter than ${traderConfig.MIN_FORWARD_DAYS} days.`] : []),
    ...((metrics.expectancyR ?? Number.NEGATIVE_INFINITY) <= 0 ? ['After-cost test expectancy is not positive.'] : []),
    ...((metrics.profitFactor ?? 0) <= 1 ? ['After-cost test profit factor does not exceed one.'] : []),
    ...(metrics.netReturnPct === null || metrics.maxDrawdownPct === null ? ['The test-period equity curve has missing marks; return and drawdown are unavailable.'] : []),
    ...(buyAndHold === null ? ['Buy-and-hold baseline is unavailable for this test-period coverage.']
      : metrics.netReturnPct === null || metrics.netReturnPct <= buyAndHold.returnPct ? ['After-cost test equity return does not beat buy-and-hold over the same test period.'] : []),
    ...(randomEntryReturnPct === null ? ['Seeded random-entry baseline is unavailable: no valid planner exit geometry or complete marked runs.']
      : metrics.netReturnPct === null || metrics.netReturnPct <= randomEntryReturnPct ? ['After-cost test equity return does not beat the seeded random-entry baseline over the same test period.'] : []),
  ];
  const configHash = replay.configHash;
  return {
    pipelineVersion: PIPELINE_VERSION,
    symbol: input.symbol,
    triggerTimeframe: input.triggerTimeframe,
    datasetId,
    datasetVersions,
    codeRevision: input.codeRevision,
    strategyVersion: 'trend-pullback-v1',
    engineVersions,
    configHash,
    split: { trainingEndIndex: input.trainingEndIndex, testStartIndex: input.testStartIndex, trainingEndTime, testStartTime, testEndTime },
    costs: { feeRate: input.feeRate, slippageRate: input.slippageRate },
    metrics,
    baselines: { buyAndHoldReturnPct: buyAndHold?.returnPct ?? null,
      buyAndHoldMaxDrawdownPct: buyAndHold?.maxDrawdownPct ?? null,
      randomEntryReturnPct, randomEntryMaxDrawdownPct, randomEntryPositionsPerRun, randomRuns },
    validation: { passed: reasons.length === 0, promotionEligible: reasons.length === 0, reasons },
    replay: { trades: replay.trades, openPositions: replay.openPositions,
      equityCurve: replay.equityCurve, finalPlans: replay.finalPlans },
    snapshot: input.series.map(({ timeframe, candles }) => ({ timeframe, candles })),
  };
}
