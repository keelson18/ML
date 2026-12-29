import type { Candle, MLPrediction, Timeframe } from '../../../src/lib/types';
import { fingerprintCandleDataset } from '../../../shared/candle-dataset';
import { readJsonSafe } from '../../../shared/http';
import { config } from '../config.js';

export class MLPredictionServiceError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

const missingModelUntil = new Map<string, number>();
const existingPredictionCache = new Map<string, { expiresAt: number; prediction: MLPrediction }>();
const MISSING_MODEL_CACHE_MS = 5 * 60 * 1000;
const EXISTING_PREDICTION_CACHE_MS = 30_000;

function isFeatureSnapshot(value: unknown): value is Record<string, number> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length > 0
    && Object.values(value).every((item) => typeof item === 'number' && Number.isFinite(item)));
}

function isValidPrediction(value: unknown, pair: string, timeframe: Timeframe): value is MLPrediction {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  if (item.schema_version !== 'prediction-v2'
    || !['ohlcv-indicators-14-v1', 'ohlcv-mtf-compact-v1', 'ohlcv-regime-18-v2', 'ohlcv-regime-mtf-compact-v2'].includes(String(item.feature_schema_version))) return false;
  if (['ohlcv-mtf-compact-v1', 'ohlcv-regime-mtf-compact-v2'].includes(String(item.feature_schema_version))
    && (typeof item.feature_dataset_id !== 'string' || item.feature_dataset_id.length === 0)) return false;
  if (!item.probabilities || typeof item.probabilities !== 'object') return false;
  const probabilities = item.probabilities as Record<string, unknown>;
  if (!['buy', 'sell', 'no_trade'].every((key) => typeof probabilities[key] === 'number'
    && Number.isFinite(probabilities[key] as number)
    && (probabilities[key] as number) >= 0
    && (probabilities[key] as number) <= 1)) return false;
  const probabilityValues = ['buy', 'sell', 'no_trade'].map((key) => probabilities[key] as number);
  if (Math.abs(probabilityValues.reduce((sum, value) => sum + value, 0) - 1) > 0.01) return false;
  if (!['BUY', 'SELL', 'NO_TRADE'].includes(String(item.prediction))) return false;
  if (typeof item.calibrated !== 'boolean') return false;
  if (item.calibration_method !== null && typeof item.calibration_method !== 'string') return false;
  if (!Array.isArray(item.abstention_reasons) || item.abstention_reasons.some((reason) => typeof reason !== 'string')) return false;
  if (!['aligned', 'opposed', 'mixed', 'unavailable'].includes(String(item.higher_timeframe_alignment))) return false;
  if (!['no-edge', 'candidate', 'approved'].includes(String(item.edge_status))) return false;
  return item.pair === pair
    && item.timeframe === timeframe
    && typeof item.probability === 'number' && Number.isFinite(item.probability) && item.probability >= 0 && item.probability <= 1
    && typeof item.directional_probability === 'number' && Number.isFinite(item.directional_probability)
    && item.directional_probability >= 0 && item.directional_probability <= 1
    && (item.expected_move_pct === null || (typeof item.expected_move_pct === 'number' && Number.isFinite(item.expected_move_pct)))
    && typeof item.model_version === 'string' && item.model_version.length > 0
    && typeof item.training_dataset_id === 'string' && item.training_dataset_id.length > 0
    && isFeatureSnapshot(item.feature_snapshot)
    && typeof item.dataset_id === 'string' && item.dataset_id.length > 0
    && typeof item.data_end === 'number' && Number.isSafeInteger(item.data_end) && item.data_end > 0
    && typeof item.data_fetched_at === 'number' && Number.isFinite(item.data_fetched_at)
    && typeof item.prediction_timestamp === 'string' && Number.isFinite(Date.parse(item.prediction_timestamp))
    && ['low', 'medium', 'high'].includes(String(item.confidence))
    && ['no-edge', 'candidate', 'approved'].includes(String(item.edge_status));
}

async function requestPrediction(
  pair: string,
  timeframe: Timeframe,
  accessToken: string | undefined,
  trainIfMissing: boolean,
  expectedCandles?: readonly Candle[],
): Promise<MLPrediction> {
  if (!config.supabaseUrl || !config.supabaseAnonKey) {
    throw new MLPredictionServiceError('ML prediction service is not configured.', 503);
  }
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    apikey: config.supabaseAnonKey,
  };
  if (!accessToken) headers.Authorization = `Bearer ${config.supabaseAnonKey}`; // Satisfy Supabase verify_jwt; x-api-key separately authorizes the service operation.
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  else if (config.mlServiceApiKey.trim().length >= 32) headers['x-api-key'] = config.mlServiceApiKey.trim();
  else throw new MLPredictionServiceError('Service-to-service ML authentication is not configured.', 503);

  let response: Response;
  try {
    response = await fetch(`${config.supabaseUrl.replace(/\/$/, '')}/functions/v1/ml-predict/predict`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ pair, timeframe, trainIfMissing, ...(expectedCandles ? { expectedCandles } : {}) }),
      signal: AbortSignal.timeout(60_000),
    });
  } catch {
    throw new MLPredictionServiceError('ML prediction service is unreachable.', 502);
  }
  const { payload } = await readJsonSafe<MLPrediction & { error?: string }>(response);
  if (!response.ok) {
    throw new MLPredictionServiceError(payload?.error ?? `ML prediction failed (${response.status}).`, response.status);
  }
  if (!isValidPrediction(payload, pair, timeframe)) {
    throw new MLPredictionServiceError('ML prediction service returned invalid or mismatched model lineage.', 502);
  }
  if (expectedCandles) {
    const expectedFingerprint = await fingerprintCandleDataset(pair, timeframe, expectedCandles);
    if (payload.dataset_id !== expectedFingerprint) {
      throw new MLPredictionServiceError('ML prediction candle series does not match the analyzed chart dataset.', 409);
    }
  }
  return payload;
}

export async function fetchMLPrediction(
  pair: string,
  timeframe: Timeframe,
  accessToken: string,
  expectedCandles?: readonly Candle[],
): Promise<MLPrediction> {
  if (expectedCandles && (expectedCandles.length < 210 || expectedCandles.length > 1000)) {
    throw new MLPredictionServiceError('At least 210 closed candles are required for the ML feature window.', 422);
  }
  return requestPrediction(pair, timeframe, accessToken, true, expectedCandles);
}

// Autonomous scanner inference is read-only: it can use an already trained, fresh model,
// but it must never fan out first-time model training across the whole market universe.
export async function fetchExistingMLPrediction(
  pair: string,
  timeframe: Timeframe,
  expectedCandles?: readonly Candle[],
): Promise<MLPrediction | undefined> {
  if (config.mlServiceApiKey.trim().length < 32) return undefined;
  if (expectedCandles && (expectedCandles.length < 210 || expectedCandles.length > 1000)) return undefined;
  const modelKey = `${pair}:${timeframe}`;
  if ((missingModelUntil.get(modelKey) ?? 0) > Date.now()) return undefined;
  const datasetFingerprint = expectedCandles
    ? await fingerprintCandleDataset(pair, timeframe, expectedCandles)
    : 'latest';
  const cached = existingPredictionCache.get(modelKey);
  const cacheMatchesDataset = !expectedCandles || cached?.prediction.dataset_id === datasetFingerprint;
  // A base-chart fingerprint cannot prove that higher-timeframe history is unchanged.
  // Bypass the prediction cache whenever exact candles are supplied; the Edge
  // Function must rebuild and fingerprint every timeframe before returning a result.
  if (cached && !expectedCandles && cacheMatchesDataset && cached.expiresAt > Date.now()) return cached.prediction;
  try {
    const prediction = await requestPrediction(pair, timeframe, undefined, false, expectedCandles);
    existingPredictionCache.set(modelKey, { prediction, expiresAt: Date.now() + EXISTING_PREDICTION_CACHE_MS });
    return prediction;
  } catch (error) {
    if (error instanceof MLPredictionServiceError && error.status === 404) {
      missingModelUntil.set(modelKey, Date.now() + MISSING_MODEL_CACHE_MS);
      return undefined;
    }
    throw error;
  }
}
