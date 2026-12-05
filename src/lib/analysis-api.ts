import type { DecisionEngineContext } from '../../backend/src/engines/decision-engine';
import { requestBackendDecision, type BackendDecision } from './backend-api';

/**
 * Compatibility entry point for the canonical authenticated backend decision route.
 * The chart-owned candles are forwarded as an authenticated, bounded snapshot;
 * the backend validates structure and candle closure before analysis.
 */
export async function requestDecisionAnalysis(context: Pick<DecisionEngineContext, 'symbol' | 'timeframe' | 'candles'> & { seriesRevision: number }): Promise<BackendDecision | null> {
  return requestBackendDecision(context.symbol, context.timeframe, context.candles, context.seriesRevision);
}
