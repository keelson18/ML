import { getStrategyAvailability, LIVE_STRATEGY_IDS, runAllStrategiesWithDiagnostics, selectBestStrategy, STRATEGY_REGISTRY, type Strategy } from '../../../src/lib/strategies/index';
import type { Signal } from '../../../src/lib/types';
import type { EngineContext, EngineEvidence, EngineResult, IntelligenceEngine } from './contracts';

export interface StrategyAnalysis {
  selectedStrategy: Pick<Strategy, 'id' | 'version' | 'name' | 'type' | 'timeframes' | 'minCandles'>;
  evaluatedStrategies: { id: string; version: string; name: string; contributed: boolean; reason: string }[];
  signals: Signal[];
  executionFailures: { strategyId: string; strategy: string; message: string }[];
}

const ENGINE_NAME = 'strategy-intelligence';
const ENGINE_VERSION = '1.0.0';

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
    const selectedStrategy = selectBestStrategy(context.candles, context.timeframe);
    const { signals, failures } = runAllStrategiesWithDiagnostics(context.candles, context.timeframe);
    const availability = new Map(getStrategyAvailability(context.candles, context.timeframe).map((item) => [item.strategy.id, item]));
    const warnings: string[] = [];
    for (const failure of failures) warnings.push(`${failure.strategy} (${failure.strategyId}) failed: ${failure.message}`);

    if (context.candles.length < selectedStrategy.minCandles) {
      warnings.push(`Selected strategy requires at least ${selectedStrategy.minCandles} candles.`);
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
      status: context.candles.length < selectedStrategy.minCandles || failures.length > 0 ? 'degraded' : 'ok',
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
          const reason = !LIVE_STRATEGY_IDS.has(strategy.id) ? 'Registered for research/UI use but not enabled for live decisions.'
            : availability.get(strategy.id)?.reason ? availability.get(strategy.id)!.reason!
              : failure ? `Detector failed: ${failure.message}`
                : contributed ? 'Produced directional evidence.' : 'Eligible and evaluated; no directional evidence emitted.';
          return { id: strategy.id, version: strategy.version, name: strategy.name, contributed, reason };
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
