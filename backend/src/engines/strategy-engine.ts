import { getStrategyAvailability, LIVE_STRATEGY_IDS, runAllStrategiesWithDiagnostics, selectBestStrategy, STRATEGY_REGISTRY, type Strategy } from '../../../src/lib/strategies/index';
import type { Signal } from '../../../src/lib/types';
import type { EngineContext, EngineEvidence, EngineResult, IntelligenceEngine } from './contracts';
import type { TrendSnapshot } from '../../../src/lib/trend';

export interface StrategyAnalysis {
  selectedStrategy: Pick<Strategy, 'id' | 'version' | 'name' | 'type' | 'timeframes' | 'minCandles'>;
  evaluatedStrategies: { id: string; version: string; name: string; contributed: boolean; status: 'eligible_and_contributed' | 'eligible_no_setup' | 'ineligible_with_reason' | 'failed_with_diagnostic'; reason: string }[];
  signals: Signal[];
  executionFailures: { strategyId: string; strategy: string; message: string }[];
}

const ENGINE_NAME = 'strategy-intelligence';
const ENGINE_VERSION = '2.0.0';

function trendIneligibility(strategy: Strategy, trend: TrendSnapshot | undefined): string | undefined {
  if (!trend) return 'Versioned trend context is unavailable.';
  const directional = trend.direction === 'up' || trend.direction === 'down';
  const aligned = (score: number | null) => score !== null && (trend.direction === 'up' ? score > 0 : trend.direction === 'down' ? score < 0 : false);
  if (strategy.type === 'trend' && (!directional || !['strong', 'moderate'].includes(trend.strength))) return 'Trend continuation requires a directional moderate or strong trend.';
  if (strategy.type === 'momentum' && (!directional || !aligned(trend.components.momentum.score))) return 'Momentum setup is not confirmed in the current trend direction.';
  if (strategy.type === 'contrarian' && !['ranging', 'compression'].includes(trend.regime)) return 'Mean-reversion setup requires a classified range or compression.';
  if (strategy.type === 'breakout' && !['breakout', 'compression', 'ranging'].includes(trend.regime)) return 'Breakout setup requires a range/compression context or a close-confirmed breakout.';
  if (strategy.type === 'volatility' && !['high', 'extreme'].includes(trend.volatility) && trend.regime !== 'compression') return 'Volatility strategy requires elevated volatility or classified compression.';
  if (strategy.type === 'institutional' && !trend.lastConfirmedStructureEvent && trend.components.structure.score === null) return 'Confirmed structure evidence is unavailable.';
  if (strategy.type === 'adaptive' && trend.regime === 'uncertain') return 'Adaptive strategy is paused while the market regime is uncertain.';
  return undefined;
}

function signalDirection(signal: Signal): EngineEvidence['direction'] {
  if (signal.side === 'buy') return 'bullish';
  if (signal.side === 'sell') return 'bearish';
  return 'neutral';
}

function buildEvidence(signals: Signal[]): EngineEvidence[] {
  return signals.map((signal, index) => ({
    id: `${ENGINE_NAME}:${signal.strategy}:${index}`,
    kind: 'calculated',
    source: signal.strategy,
    direction: signalDirection(signal),
    score: signal.confidence,
    explanation: signal.reason,
  }));
}

export const strategyIntelligenceEngine: IntelligenceEngine<StrategyAnalysis> = {
  name: ENGINE_NAME,
  version: ENGINE_VERSION,

  analyze(context: EngineContext): EngineResult<StrategyAnalysis> {
    const startedAt = performance.now();
    const preferredStrategy = selectBestStrategy(context.candles, context.timeframe);
    const { signals: detectedSignals, failures } = runAllStrategiesWithDiagnostics(context.candles, context.timeframe);
    const availability = new Map(getStrategyAvailability(context.candles, context.timeframe).map((item) => [item.strategy.id, item]));
    const strategyEligibility = new Map(STRATEGY_REGISTRY.map((strategy) => {
      const dataReason = availability.get(strategy.id)?.reason;
      return [strategy.id, dataReason ?? trendIneligibility(strategy, context.trendSnapshot)];
    }));
    const eligibleIds = new Set([...strategyEligibility].filter(([, reason]) => reason === undefined).map(([id]) => id));
    const signals = detectedSignals.filter((signal) => signal.strategyId !== undefined && eligibleIds.has(signal.strategyId));
    const contributedIds = new Set(signals.filter((signal) => signal.side !== 'neutral').map((signal) => signal.strategyId));
    const selectedStrategy = eligibleIds.has(preferredStrategy.id) ? preferredStrategy
      : STRATEGY_REGISTRY.find((strategy) => contributedIds.has(strategy.id))
        ?? STRATEGY_REGISTRY.find((strategy) => eligibleIds.has(strategy.id)) ?? preferredStrategy;
    const warnings: string[] = [];
    for (const failure of failures) warnings.push(`${failure.strategy} (${failure.strategyId}) failed: ${failure.message}`);

    if (context.candles.length < selectedStrategy.minCandles) {
      warnings.push(`Selected strategy requires at least ${selectedStrategy.minCandles} candles.`);
    }
    if (!context.trendSnapshot || context.trendSnapshot.regime === 'uncertain' || context.trendSnapshot.direction === 'unknown') {
      warnings.push('Trend/regime eligibility is degraded because the trend snapshot is unavailable or uncertain.');
    }
    if (signals.length === 0) {
      warnings.push('No strategy or pattern signals were detected.');
    }

    const attributable = signals.filter((signal) => signal.side !== 'neutral' && signal.strategyId === selectedStrategy.id);
    const hasSelectedContribution = attributable.length > 0;
    const reportedStrategy = selectedStrategy;
    if (!hasSelectedContribution) warnings.push(`Selected strategy ${selectedStrategy.name} produced no attributable directional evidence.`);
    const confidence = signals.length > 0
      ? Math.max(...signals.map((signal) => signal.confidence))
      : 0;

    return {
      engineName: ENGINE_NAME,
      engineVersion: ENGINE_VERSION,
      timestamp: new Date().toISOString(),
      inputContextId: context.inputContextId,
      status: context.candles.length < selectedStrategy.minCandles || failures.length > 0 || !context.trendSnapshot || context.trendSnapshot.regime === 'uncertain' || context.trendSnapshot.direction === 'unknown' ? 'degraded' : 'ok',
      result: {
        selectedStrategy: {
          id: reportedStrategy.id,
          version: reportedStrategy.version,
          name: reportedStrategy.name,
          type: reportedStrategy.type,
          timeframes: reportedStrategy.timeframes,
          minCandles: reportedStrategy.minCandles,
        },
        evaluatedStrategies: STRATEGY_REGISTRY.map((strategy) => {
          const failure = failures.find((item) => item.strategyId === strategy.id);
          const contributed = signals.some((signal) => signal.strategyId === strategy.id && signal.side !== 'neutral');
          const reason = failure ? `Detector failed: ${failure.message}`
            : !LIVE_STRATEGY_IDS.has(strategy.id) ? 'Registered for research/UI use but not enabled for live decisions.'
              : strategyEligibility.get(strategy.id) ? strategyEligibility.get(strategy.id)!
                : contributed ? 'Produced directional evidence; trend/regime eligibility passed.' : `Eligible under ${context.trendSnapshot?.regime ?? 'unknown'} regime; no directional setup was emitted.`;
          const status = failure ? 'failed_with_diagnostic' as const
            : reason === 'Produced directional evidence; trend/regime eligibility passed.' ? 'eligible_and_contributed' as const
              : !LIVE_STRATEGY_IDS.has(strategy.id) || strategyEligibility.get(strategy.id) ? 'ineligible_with_reason' as const
                : 'eligible_no_setup' as const;
          return { id: strategy.id, version: strategy.version, name: strategy.name, contributed, status, reason };
        }),
        signals,
        executionFailures: failures,
      },
      confidence,
      evidence: buildEvidence(signals),
      warnings,
      latencyMs: performance.now() - startedAt,
    };
  },
};
