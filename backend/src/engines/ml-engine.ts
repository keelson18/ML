import type { MLPrediction } from '../../../src/lib/types';
import type { EngineContext, EngineEvidence, EngineResult, IntelligenceEngine } from './contracts';

export interface MLEngineContext extends EngineContext {
  prediction?: MLPrediction;
  featureSnapshot?: Record<string, number>;
  datasetId?: string;
  calibration?: {
    modelVersion: string;
    timeframe: string;
    sampleCount: number;
    brierScore: number;
    measuredAt: string;
  };
}

export interface MLPredictionAnalysis {
  available: boolean;
  prediction?: MLPrediction;
  featureCount: number;
  lineageComplete: boolean;
  calibrated: boolean;
  usable: boolean;
}

const ENGINE_NAME = 'ml-intelligence';
const ENGINE_VERSION = '1.1.0';
const SUPPORTED_FEATURE_SCHEMAS = new Set(['ohlcv-indicators-14-v1', 'ohlcv-mtf-compact-v1']);

export const mlIntelligenceEngine: IntelligenceEngine<MLPredictionAnalysis> & {
  analyze(context: MLEngineContext): EngineResult<MLPredictionAnalysis>;
} = {
  name: ENGINE_NAME,
  version: ENGINE_VERSION,

  analyze(context: MLEngineContext): EngineResult<MLPredictionAnalysis> {
    const startedAt = performance.now();
    const prediction = context.prediction;
    const directionalProbability = prediction?.directional_probability
      ?? (prediction?.prediction === 'down' || prediction?.prediction === 'SELL'
        ? (prediction?.probabilities?.sell ?? 1 - (prediction?.probability ?? 0.5))
        : prediction?.prediction === 'flat' || prediction?.prediction === 'NO_TRADE'
          ? (prediction?.probabilities?.no_trade ?? 0.5)
          : (prediction?.probabilities?.buy ?? prediction?.probability ?? 0.5));
    const featureCount = context.featureSnapshot ? Object.keys(context.featureSnapshot).length : 0;
    const featureSchemaSupported = Boolean(prediction?.feature_schema_version
      && SUPPORTED_FEATURE_SCHEMAS.has(prediction.feature_schema_version));
    // MTF features depend on higher-timeframe candles in addition to the base
    // chart series. Require their independent fingerprint before trusting lineage.
    const featureDatasetLineageComplete = prediction?.feature_schema_version !== 'ohlcv-mtf-compact-v1'
      || Boolean(prediction.feature_dataset_id);
    const lineageComplete = Boolean(prediction?.model_version && prediction.training_dataset_id
      && context.datasetId && featureCount > 0 && featureDatasetLineageComplete);
    const lineageMatches = Boolean(
      prediction
      && prediction.pair === context.symbol
      && prediction.timeframe === context.timeframe
      && prediction.dataset_id === context.datasetId
      && prediction.data_end === context.candles.at(-1)?.time,
    );
    const predictionAgeMs = prediction?.prediction_timestamp
      ? Date.now() - Date.parse(prediction.prediction_timestamp)
      : Number.POSITIVE_INFINITY;
    const dataFresh = prediction?.data_fetched_at !== undefined
      && Number.isFinite(prediction.data_fetched_at)
      && Date.now() - prediction.data_fetched_at >= 0
      && Date.now() - prediction.data_fetched_at <= 5 * 60 * 1000;
    const predictionFresh = Number.isFinite(predictionAgeMs)
      && predictionAgeMs >= 0 && predictionAgeMs <= 5 * 60 * 1000;
    const calibrated = Boolean(prediction
      && prediction.schema_version === 'prediction-v2'
      && prediction.calibrated === true
      && ((prediction.calibration_method ?? '').length > 0));
    const usable = Boolean(prediction
      && prediction.schema_version === 'prediction-v2'
      && ['ohlcv-indicators-14-v1', 'ohlcv-mtf-compact-v1', 'ohlcv-regime-18-v2', 'ohlcv-regime-mtf-compact-v2'].includes(String(prediction.feature_schema_version))
      && prediction.calibrated === true
      && prediction.probabilities
      && prediction.probabilities.buy >= 0
      && prediction.probabilities.buy <= 1
      && prediction.probabilities.sell >= 0
      && prediction.probabilities.sell <= 1
      && prediction.probabilities.no_trade >= 0
      && prediction.probabilities.no_trade <= 1
      && lineageComplete
      && lineageMatches
      && dataFresh
      && predictionFresh
      && prediction.edge_status === 'approved');
    const result: MLPredictionAnalysis = {
      available: prediction !== undefined,
      prediction,
      featureCount,
      lineageComplete,
      calibrated,
      usable,
    };
    const warnings: string[] = [];
    if (!prediction) warnings.push('No ML prediction was supplied.');
    else if (prediction.schema_version !== 'prediction-v2' || !['ohlcv-indicators-14-v1', 'ohlcv-mtf-compact-v1', 'ohlcv-regime-18-v2', 'ohlcv-regime-mtf-compact-v2'].includes(String(prediction.feature_schema_version))) warnings.push('Legacy binary ML prediction is rejected; prediction-v2 contract is required.');
    else if (prediction.calibrated !== true) warnings.push('ML probabilities are uncalibrated; prediction remains informational only.');
    else if (!lineageComplete || !lineageMatches) warnings.push('ML prediction lineage is incomplete or mismatched; prediction is informational only.');
    else if (!dataFresh || !predictionFresh) warnings.push('ML prediction data or prediction timestamp is stale, future-dated, or invalid; prediction is informational only.');
    else if (prediction.edge_status !== 'approved') warnings.push('ML model is not approved for directional evidence; prediction is informational only.');
    const evidence: EngineEvidence[] = prediction
      ? [{
        id: `${ENGINE_NAME}:${prediction.model_version}:${prediction.pair}:${prediction.timeframe}`,
        kind: 'predicted',
        source: ENGINE_NAME,
        direction: prediction.prediction === 'up' || prediction.prediction === 'BUY' ? 'bullish'
          : prediction.prediction === 'down' || prediction.prediction === 'SELL' ? 'bearish'
            : 'neutral',
        score: usable ? directionalProbability : 0,
        explanation: `${prediction.prediction} prediction at ${(directionalProbability * 100).toFixed(1)}% directional score from model ${prediction.model_version}.`,
      }]
      : [];

    return {
      engineName: ENGINE_NAME,
      engineVersion: ENGINE_VERSION,
      timestamp: new Date().toISOString(),
      inputContextId: context.inputContextId,
      status: usable ? 'ok' : 'degraded',
      result,
      confidence: usable ? directionalProbability : 0,
      evidence,
      warnings,
      latencyMs: performance.now() - startedAt,
    };
  },
};
