// Builds decision-engine risk context from actual plans and marked account state.
import { masterDecisionEngine, type DecisionEngineContext } from '../engines/decision-engine';
import { resolveDecisionAssumptions } from '../engines/decision-assumptions';
import type { Candle, Timeframe } from '../../../src/lib/types';
import type { MarketType } from '../../../src/lib/types';
import type { MLPrediction } from '../../../src/lib/types';
import type { TradePlan } from '../trader/types';
import { resolveExecutionCostRates, traderConfig } from '../trader/config';
import { getMarket } from '../../../src/lib/markets';

export function resolveSymbolSpreadRate(input: { absoluteSpread?: number; fractionalSpread?: number; referencePrice?: number }): number | undefined {
  if (input.absoluteSpread !== undefined) {
    if (!Number.isFinite(input.absoluteSpread) || input.absoluteSpread < 0 || !Number.isFinite(input.referencePrice) || !input.referencePrice || input.referencePrice <= 0) return undefined;
    return input.absoluteSpread / input.referencePrice;
  }
  if (input.fractionalSpread !== undefined && Number.isFinite(input.fractionalSpread) && input.fractionalSpread >= 0 && input.fractionalSpread <= 1) return input.fractionalSpread;
  return undefined;
}

export interface SymbolExecutionCosts {
  feeRatePerSide: number;
  spreadRateRoundTrip: number;
  slippageRatePerSide: number;
}

/** Resolves per-symbol overrides first, then the documented global per-side fallbacks. */
export function resolveSymbolExecutionCosts(input: {
  symbol: string;
  spreadRateRoundTrip?: number;
  feeRates: Record<string, number>;
  slippageRates: Record<string, number>;
  defaultFeeRatePerSide: number;
  defaultSlippageRatePerSide: number;
}): SymbolExecutionCosts | undefined {
  const { spreadRateRoundTrip } = input;
  if (spreadRateRoundTrip === undefined || !Number.isFinite(spreadRateRoundTrip) || spreadRateRoundTrip < 0 || spreadRateRoundTrip >= 1) return undefined;
  const configured = resolveExecutionCostRates(input.symbol);
  const feeRatePerSide = input.feeRates[input.symbol] ?? configured.feeRatePerSide ?? input.defaultFeeRatePerSide;
  const slippageRatePerSide = input.slippageRates[input.symbol] ?? configured.slippageRatePerSide ?? input.defaultSlippageRatePerSide;
  if (![feeRatePerSide, slippageRatePerSide].every((rate) => Number.isFinite(rate) && rate >= 0 && rate < 1)) return undefined;
  return { feeRatePerSide, spreadRateRoundTrip, slippageRatePerSide };
}

export interface AnalyzeInput {
  symbol: string;
  timeframe: Timeframe;
  candles: Candle[];
  candlesByTimeframe?: Partial<Record<'1h' | '4h' | '1d', Candle[]>>;
  inputContextId?: string;
  plan?: TradePlan;
  candleClosure?: 'verified_closed' | 'forming' | 'unknown';
  dataState?: 'ready' | 'degraded' | 'stale' | 'failed';
  dataSource?: { provider: string; fetchedAt: number; datasetId: string; marketType?: MarketType };
  ml?: { prediction?: MLPrediction; featureSnapshot?: Record<string, number>; datasetId?: string };
}

async function buildContext(input: AnalyzeInput): Promise<DecisionEngineContext> {
  const inputMarket = getMarket(input.symbol);
  if (!inputMarket) throw new Error(`Unsupported canonical market symbol: ${input.symbol}.`);
  const latest = input.candles[input.candles.length - 1];
  const supportedTrigger = input.plan && (input.plan.trigger.kind === 'close_above_level' || input.plan.trigger.kind === 'close_below_level')
    ? { kind: input.plan.trigger.kind, level: input.plan.trigger.level } as const : undefined;
  const spreadRateRoundTrip = resolveSymbolSpreadRate({ absoluteSpread: traderConfig.SPREAD_VALUES_JSON[input.symbol], fractionalSpread: traderConfig.SPREAD_RATES_JSON[input.symbol], referencePrice: latest?.close });
  const executionCosts = resolveSymbolExecutionCosts({
    symbol: input.symbol,
    spreadRateRoundTrip,
    feeRates: traderConfig.FEE_RATES_JSON,
    slippageRates: traderConfig.SLIPPAGE_RATES_JSON,
    defaultFeeRatePerSide: traderConfig.FEE_RATE,
    defaultSlippageRatePerSide: traderConfig.SLIPPAGE_RATE,
  });
  return {
    inputContextId: input.inputContextId ?? `${input.symbol}:${input.timeframe}:${latest?.time ?? Date.now()}`,
    symbol: input.symbol,
    timeframe: input.timeframe,
    candles: input.candles,
    assumptions: resolveDecisionAssumptions(traderConfig.MIN_RR, executionCosts),
    candlesByTimeframe: input.candlesByTimeframe,
    observedAt: Math.floor(Date.now() / 1000),
    analysisOnly: true,
    entryZone: input.plan?.zone,
    tradePlan: input.plan && supportedTrigger ? {
      zone: input.plan.zone, thesisInvalidation: input.plan.thesisInvalidation ?? input.plan.invalidation,
      protectiveStop: input.plan.invalidation, trigger: supportedTrigger,
      targets: input.plan.targets.map(({ price }) => ({ price })),
    } : undefined,
    candleClosure: input.candleClosure ?? 'unknown',
    dataState: input.dataState ?? 'degraded',
    dataSource: input.dataSource,
    ml: input.ml,
    risk: {
      state: { currentDailyPnL: 0, currentWeeklyPnL: 0, currentDrawdown: 0, currentExposure: 0, currentLeverage: 0 },
      limits: {
        maxDailyLoss: -traderConfig.DAILY_LOSS_STOP_PCT / 100,
        maxWeeklyLoss: -traderConfig.WEEKLY_LOSS_STOP_PCT / 100,
        maxDrawdown: -traderConfig.MAX_DRAWDOWN_PCT / 100,
        maxPortfolioExposure: traderConfig.MAX_GROSS_EXPOSURE_PCT / 100,
        maxLeverage: 1,
        minRiskReward: traderConfig.MIN_RR,
      },
      ruleVersion: 'trader-risk-config-1.0.0',
    },
    portfolio: {
      value: 0,
      positions: [],
      limits: {
        maxExposureRatio: traderConfig.MAX_GROSS_EXPOSURE_PCT / 100,
        maxConcentrationRisk: traderConfig.MAX_SYMBOL_EXPOSURE_PCT / 100,
        maxCorrelationRisk: traderConfig.MAX_CORRELATED_POSITIONS / traderConfig.MAX_CONCURRENT_POSITIONS,
      },
      ruleVersion: 'trader-risk-config-1.0.0',
    },
  };
}

export async function analyze(input: AnalyzeInput) {
  if (!input?.symbol || !input.timeframe || !Array.isArray(input.candles) || input.candles.length < 60) {
    throw new Error('A symbol, timeframe, and at least 60 candles are required.');
  }
  const context = await buildContext(input);
  const decision = masterDecisionEngine.analyze(context);
  return { decision };
}
