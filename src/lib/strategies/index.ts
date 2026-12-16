import type { Candle, Signal, Timeframe } from '../types';
import { rsi, bollinger } from '../indicators';
import { STRATEGY_LIBRARY } from './library';
import { detectCandlestickPatterns } from '../patterns/candlestick-patterns';
import { detectExtendedChartPatterns } from '../patterns/chart-patterns';
import { detectHeadShoulders, detectDoubleTopBottom, detectTriangleFlag } from './legacy-patterns';
import { analyzeMarketStructure } from '../market-structure';
import { adx } from '../indicators/adx';

export type StrategyCategory = 'Trend' | 'Momentum' | 'Breakout' | 'Mean Reversion' | 'Market Structure' | 'Liquidity' | 'Price Action' | 'Volume' | 'Divergence' | 'Volatility' | 'Multi-factor / Confluence' | 'Additional';
export type StrategyParameters = Readonly<Record<string, number>>;
export type AttributedSignal = Signal & { strategyId: string; strategyVersion: string };

export interface Strategy {
  id: string;
  version: string;
  name: string;
  category: StrategyCategory;
  type: 'momentum' | 'trend' | 'contrarian' | 'neutral' | 'breakout' | 'volatility' | 'institutional' | 'adaptive';
  description: string;
  timeframes: Timeframe[];
  minCandles: number;
  defaultParameters: Record<string, number>;
  requiresVolume?: boolean;
  detect: (candles: Candle[], timeframe: Timeframe, parameters?: StrategyParameters) => Signal[];
}

export const STRATEGY_CATEGORIES: StrategyCategory[] = [
  'Trend', 'Momentum', 'Breakout', 'Mean Reversion', 'Market Structure', 'Liquidity',
  'Price Action', 'Volume', 'Divergence', 'Volatility', 'Multi-factor / Confluence', 'Additional',
];

export const bollingerStrategy: Strategy = {
  id: 'bollinger-volatility',
  version: '1.1.0',
  name: 'Bollinger Volatility',
  category: 'Additional',
  type: 'volatility',
  description: 'Uses the existing band-compression and price-position setup.',
  timeframes: ['15m', '1h', '4h', '1d'],
  minCandles: 60,
  defaultParameters: { period: 20, standardDeviations: 2, squeezeLookback: 50 },
  detect(candles, _timeframe, parameters = { period: 20, standardDeviations: 2, squeezeLookback: 50 }) {
    const closes = candles.map((c) => c.close);
    const period = Math.floor(parameters.period);
    const squeezeLookback = Math.floor(parameters.squeezeLookback);
    const { upper, lower, middle, width } = bollinger(closes, period, parameters.standardDeviations);
    const i = closes.length - 1;
    const lookback = width.slice(Math.max(0, i - squeezeLookback), i).filter(Number.isFinite);
    if (!lookback.length || !Number.isFinite(width[i])) return [];
    const isSqueeze = width[i] <= Math.min(...lookback) * 1.2;
    const side = closes[i] > upper[i] ? 'sell' : closes[i] < lower[i] ? 'buy' : isSqueeze && closes[i] > middle[i] ? 'buy' : isSqueeze && closes[i] < middle[i] ? 'sell' : 'neutral';
    return [signal('Bollinger Volatility', side, isSqueeze ? 0.5 : 0.45, side === 'buy' ? 'Volatility setup favors upside expansion' : side === 'sell' ? 'Volatility setup favors downside expansion' : 'Bollinger bands stable')];
  },
};

export const STRATEGY_REGISTRY: Strategy[] = [...STRATEGY_LIBRARY, bollingerStrategy, {
  id: 'chart-pattern', version: '1.0.0', name: 'Chart Pattern', category: 'Additional', type: 'institutional',
  description: 'Attributed candlestick and chart pattern evidence.', timeframes: ['5m', '15m', '1h', '4h', '1d'], minCandles: 30, defaultParameters: {}, detect: () => [],
}];
// Strategies available to the live intelligence evaluator. A strategy can be
// registered for research/UI inspection without being eligible for decisions;
// this allowlist is the explicit production promotion boundary.
export const LIVE_STRATEGY_IDS = new Set([
  'ma-crossover', 'ema-trend', 'adx-trend-strength', 'trend-pullback', 'mtf-trend-alignment',
  'rsi-momentum', 'macd-momentum', 'stochastic-momentum', 'momentum-breakout', 'roc-momentum',
  'range-breakout', 'donchian-breakout', 'volatility-breakout', 'atr-breakout', 'consolidation-breakout',
  'mean-reversion', 'vwap-mean-reversion', 'support-resistance', 'volatility-expansion-reversion',
  'bos-continuation', 'choch-reversal', 'higher-high-higher-low-continuation', 'lower-high-lower-low-continuation',
  'structure-break-retest', 'liquidity-sweep', 'stop-run-reversal', 'equal-high-low-sweep',
  'liquidity-sweep-structure-confirmation', 'engulfing-confirmation', 'pin-bar-reversal',
  'inside-bar-breakout', 'rejection-candle', 'break-and-retest', 'volume-breakout',
  'volume-confirmation', 'obv-trend-confirmation', 'volume-divergence', 'rsi-divergence',
  'macd-divergence', 'price-volume-divergence', 'atr-expansion', 'atr-compression-breakout',
  'volatility-regime-transition', 'trend-momentum', 'trend-pullback-structure', 'breakout-volume',
  'liquidity-sweep-bos', 'multi-timeframe-confluence', 'regime-adaptive', 'bollinger-volatility',
  'trend-following', 'chart-pattern', 'engulfing-confirmation', 'break-and-retest',
]);

export function getStrategy(strategyId: string): Strategy | undefined {
  return STRATEGY_REGISTRY.find((strategy) => strategy.id === strategyId);
}

function effectiveParameters(strategy: Strategy, overrides: StrategyParameters = {}): StrategyParameters | undefined {
  if (Object.keys(overrides).some((key) => !(key in strategy.defaultParameters))) return undefined;
  const values = { ...strategy.defaultParameters, ...overrides };
  for (const [key, value] of Object.entries(values)) {
    if (!Number.isFinite(value) || value <= 0) return undefined;
    if (/(period|lookback|swingleft|swingright|factor)$/i.test(key) && !Number.isInteger(value)) return undefined;
  }
  if (values.fastPeriod !== undefined && values.slowPeriod !== undefined && values.fastPeriod >= values.slowPeriod) return undefined;
  if (values.oversold !== undefined && values.overbought !== undefined && values.oversold >= values.overbought) return undefined;
  if (values.proximity !== undefined && values.proximity >= 0.5) return undefined;
  return values;
}

function getIneligibilityReason(strategy: Strategy, candles: Candle[], timeframe: Timeframe, parameters = strategy.defaultParameters): string | undefined {
  if (!strategy.timeframes.includes(timeframe)) return `Not supported on ${timeframe}`;
  const parameterBars = Math.max(0, ...Object.entries(parameters).filter(([key]) => /(period|lookback|channelperiod|slowperiod)$/i.test(key)).map(([, value]) => value));
  const requiredCandles = Math.max(strategy.minCandles, parameterBars + 2);
  if (candles.length < requiredCandles) return `Needs ${requiredCandles} candles`;
  if (strategy.requiresVolume && !candles.some((candle) => candle.volume > 0)) return 'Requires non-zero volume data';
  return undefined;
}

export function getStrategyAvailability(candles: Candle[], timeframe: Timeframe): { strategy: Strategy; eligible: boolean; reason?: string }[] {
  return STRATEGY_REGISTRY.map((strategy) => {
    const reason = getIneligibilityReason(strategy, candles, timeframe);
    return { strategy, eligible: !reason, reason };
  });
}

export function runStrategy(candles: Candle[], timeframe: Timeframe, strategyId: string, overrides: StrategyParameters = {}): AttributedSignal[] {
  const strategy = getStrategy(strategyId);
  if (!strategy) return [];
  const parameters = effectiveParameters(strategy, overrides);
  if (!parameters || getIneligibilityReason(strategy, candles, timeframe, parameters)) return [];
  return strategy.detect(candles, timeframe, parameters).map((result) => ({ ...result, strategyId: strategy.id, strategyVersion: strategy.version }));
}

export interface StrategyExecutionFailure {
  strategyId: string;
  strategy: string;
  message: string;
}

function collectStrategySignals(candles: Candle[], timeframe: Timeframe, strategies: Strategy[]): { signals: AttributedSignal[]; failures: StrategyExecutionFailure[] } {
  const signals: AttributedSignal[] = [];
  const failures: StrategyExecutionFailure[] = [];
  for (const strategy of strategies) {
    if (getIneligibilityReason(strategy, candles, timeframe)) continue;
    try {
      signals.push(...strategy.detect(candles, timeframe, strategy.defaultParameters).map((result): AttributedSignal => ({ ...result, strategyId: strategy.id, strategyVersion: strategy.version })));
    } catch {
      failures.push({
        strategyId: strategy.id,
        strategy: strategy.name,
        message: 'Strategy detector threw an error.',
      });
    }
  }
  return { signals, failures };
}

export function runAllLibraryStrategies(candles: Candle[], timeframe: Timeframe): AttributedSignal[] {
  return runAllLibraryStrategiesWithDiagnostics(candles, timeframe).signals;
}

export function runAllLibraryStrategiesWithDiagnostics(candles: Candle[], timeframe: Timeframe): { signals: AttributedSignal[]; failures: StrategyExecutionFailure[] } {
  return collectStrategySignals(candles, timeframe, STRATEGY_REGISTRY);
}

export function runAllStrategiesWithDiagnostics(candles: Candle[], timeframe: Timeframe): { signals: AttributedSignal[]; failures: StrategyExecutionFailure[] } {
  const collection = collectStrategySignals(candles, timeframe, STRATEGY_REGISTRY.filter((strategy) => LIVE_STRATEGY_IDS.has(strategy.id)));
  const signals = collection.signals;
  const failures = collection.failures;
  const detectors: Array<[string, () => Signal[] | Signal | null | undefined]> = [
    ['candlestick-patterns', () => detectCandlestickPatterns(candles)],
    ['extended-chart-patterns', () => detectExtendedChartPatterns(candles)],
    ...[detectHeadShoulders, detectDoubleTopBottom, detectTriangleFlag].map((detector, index): [string, () => Signal | null] => [`legacy-pattern-${index + 1}`, () => detector(candles)]),
  ];
  const patternStrategyMap: Record<string, string> = {
    'bullish engulfing': 'engulfing-confirmation', 'bearish engulfing': 'engulfing-confirmation',
    'break-and-retest': 'break-and-retest', 'break and retest': 'break-and-retest',
  };
  const patternStrategy = (name: string) => patternStrategyMap[name.trim().toLowerCase()] ?? 'chart-pattern';
  for (const [strategyId, detect] of detectors) {
    try {
      const result = detect();
      const attributed = (signal: Signal): AttributedSignal => {
        const strategyId = patternStrategy(signal.strategy);
        return { ...signal, strategyId, strategyVersion: getStrategy(strategyId)?.version ?? '1.0.0' };
      };
      if (Array.isArray(result)) signals.push(...result.map(attributed));
      else if (result) signals.push(attributed(result));
    } catch {
      failures.push({ strategyId, strategy: strategyId, message: 'Strategy detector threw an error.' });
    }
  }
  return { signals, failures };
}

export function runAllStrategies(candles: Candle[], timeframe: Timeframe): AttributedSignal[] {
  return runAllStrategiesWithDiagnostics(candles, timeframe).signals;
}

export function selectBestStrategy(candles: Candle[], timeframe: Timeframe): Strategy {
  const eligible = STRATEGY_REGISTRY.filter((strategy) => LIVE_STRATEGY_IDS.has(strategy.id) && !getIneligibilityReason(strategy, candles, timeframe));
  const fallback = eligible[0] ?? STRATEGY_REGISTRY[0];
  if (candles.length < 60) return fallback;

  const structure = analyzeMarketStructure(candles.slice(-100));
  const rsiValues = rsi(candles.map((c) => c.close), 14);
  const adxValues = adx(candles, 14).adx;
  const latestRsi = rsiValues[rsiValues.length - 1] ?? 50;
  const latestAdx = adxValues[adxValues.length - 1] ?? 0;
  if (structure.trendStrength > 0.4) return eligible.find((strategy) => strategy.id === 'trend-following') ?? fallback;
  if ((structure.state === 'ranging' || structure.state === 'consolidating') && (latestRsi > 70 || latestRsi < 30)) return eligible.find((strategy) => strategy.id === 'rsi-divergence') ?? fallback;
  if (latestAdx > 40) return eligible.find((strategy) => strategy.id === 'bollinger-volatility') ?? fallback;
  return fallback;
}

function signal(strategy: string, side: 'buy' | 'sell' | 'neutral', confidence: number, reason: string): Signal {
  return { strategy, side, confidence, reason };
}
