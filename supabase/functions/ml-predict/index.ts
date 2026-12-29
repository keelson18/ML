// Quantum Intelligence — ML prediction microservice (Edge Function).
// Replaces the Python FastAPI service from the original spec with a Deno/TS equivalent.
// Implements feature engineering + a three-class softmax classifier trained on OHLCV features,
// exposed via the same contract: POST /predict, GET /model/status, POST /retrain.
// Prediction requests require an authenticated Supabase user. Retraining is
// restricted to the server-side service key.

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.57.4";
import { readJsonRequest, readJsonSafe } from "../../../shared/http.ts";
import { resolveCorsOrigin } from "../../../shared/cors.ts";
import { computeMlFeatures, ML_FEATURE_NAMES, type MlCandle } from "../../../shared/ml-features.ts";
import { computeMtfFeatures, mtfFeatureNames, requiredMtfTimeframes, MTF_FEATURE_SCHEMA_V1 } from "../../../shared/ml-mtf-features.ts";
import { fingerprintFeatureDataset } from "../../../shared/ml-feature-dataset.ts";
import { fingerprintCandleDataset } from "../../../shared/candle-dataset.ts";
import { selectClosedCandles } from "../../../src/lib/candle-clock.ts";
import type { Timeframe } from "../../../src/lib/types.ts";
import { PREDICTION_SCHEMA_VERSION, FEATURE_SCHEMA_OHLCV_V1, applyTemperatureScaling, fitTemperatureScaling, predictSoftmax, predictionMetrics, probabilityMetrics, groupedPredictionMetrics, trainSoftmax } from "../../../shared/ml-multiclass.ts";
import { calibratedExpectedMove, calibrateExpectedReturns, compareMulticlassWithBaseline, evaluateDirectionalNetReturns, majorityClassPrediction, purgedChronologicalSplit, type ExecutionCostAssumptions, type PairedBaselineComparison, type ReturnCalibrationBucket } from "../../../shared/ml-baseline.ts";
import { evaluateModelApproval } from "../../../shared/ml-approval.ts";

function corsHeaders(origin: string | undefined): Record<string, string> {
  return {
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
    "Access-Control-Max-Age": "600",
    "Vary": "Origin",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    ...(origin ? { "Access-Control-Allow-Origin": origin } : {}),
  };
}

// ---- Config ----
// SECURITY: ML_SERVICE_API_KEY must be explicitly configured in the environment
// for protected maintenance operations. It is never sent to the browser.
function maintenanceApiKey(): string | null {
  const key = Deno.env.get("ML_SERVICE_API_KEY")?.trim();
  return key && key.length >= 32 ? key : null;
}

function backendUrl(): string | null {
  const value = Deno.env.get('BACKEND_URL')?.trim();
  if (!value) return null;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('BACKEND_URL must be a valid absolute URL.');
  }
  if (parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw new Error('BACKEND_URL must be an origin URL without credentials, paths, query parameters, or fragments.');
  }
  const functionEnvironment = Deno.env.get('ML_FUNCTION_ENV') ?? 'production';
  if (!['development', 'production'].includes(functionEnvironment)) {
    throw new Error('ML_FUNCTION_ENV must be development or production.');
  }
  if (functionEnvironment === 'production' && parsed.protocol !== 'https:') {
    throw new Error('BACKEND_URL must use HTTPS in production.');
  }
  if (functionEnvironment === 'development' && !['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('BACKEND_URL must use HTTP or HTTPS.');
  }
  return parsed.toString().replace(/\/$/, '');
}

const BACKEND_URL = backendUrl();
const PREDICTION_HORIZONS = {
  short: 3,
  intraday: 5,
  medium: 10,
  long: 20,
} as const; // candles ahead to predict
const PRED_HORIZON = PREDICTION_HORIZONS.intraday;
const DEFAULT_LABEL_ATR_MULTIPLE = 0.1;
const TRAINING_EPOCHS = 200;
const TRAINING_LEARNING_RATE = 0.1;
const MODEL_CACHE_TTL_MS = 60_000;
const MODEL_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const MODEL_RETRAIN_RETRY_MS = 6 * 60 * 60 * 1000;
const MAX_ML_REQUEST_BYTES = 512 * 1024;

class MarketDataServiceError extends Error {
  constructor(readonly status: number) {
    super('Market data service request failed.');
  }
}

function labelAtrMultiple(): number {
  const configured = Deno.env.get("ML_LABEL_ATR_MULTIPLE");
  if (configured === undefined || configured.trim() === "") return DEFAULT_LABEL_ATR_MULTIPLE;
  const value = Number(configured);
  if (!Number.isFinite(value) || value < 0) throw new Error("ML_LABEL_ATR_MULTIPLE must be a finite non-negative number.");
  return value;
}
function featureSchemaForTimeframe(timeframe: string): string {
  return requiredMtfTimeframes(timeframe).length ? MTF_FEATURE_SCHEMA_V1 : FEATURE_SCHEMA_OHLCV_V1;
}
function featureNamesForTimeframe(timeframe: string): string[] {
  return requiredMtfTimeframes(timeframe).length ? mtfFeatureNames(timeframe) : [...ML_FEATURE_NAMES];
}

// In-memory model state. NOTE: edge functions may reset between requests, so this is
// best-effort. Model weights are loaded from immutable `ml_model_artifacts` rows.
interface ModelState {
  weights: number[][];
  bias: number[];
  metrics: ModelMetrics;
  trainedAt: string;
  dataRange: { start: number; end: number };
  version: string;
  mean: number[];
  std: number[];
  pair: string;
  timeframe: string;
  trainingDatasetId: string;
  featureSchemaVersion: string;
  featureNames: string[];
  returnCalibration: ReturnCalibrationBucket[];
  probabilityTemperature: number;
  calibrated: boolean;
  calibrationMethod: string | null;
  approvalState: string;
  loadedAt: number;
}
const modelStates = new Map<string, ModelState>();
const trainingFlights = new Map<string, Promise<{ ok: boolean; metrics: ModelMetrics; version: string }>>();
const trainingRetryAfter = new Map<string, number>();
const modelKey = (pair: string, timeframe: string) => `${pair}:${timeframe}`;

async function ensureModel(supabase: SupabaseClient, pair: string, timeframe: string, accessToken: string): Promise<ModelState> {
  const key = modelKey(pair, timeframe);
  const existing = modelStates.get(key);
  const cacheTtl = existing?.approvalState === 'approved' && !existing.metrics.noEdge
    ? MODEL_CACHE_TTL_MS : Math.min(MODEL_CACHE_TTL_MS, 15_000);
  if (existing && Date.now() - existing.loadedAt < cacheTtl) return existing;
  const persisted = await loadPersistedModel(supabase, pair, timeframe);
  if (persisted) {
    modelStates.set(key, persisted);
    const ageMs = Math.max(0, Date.now() - Date.parse(persisted.trainedAt));
    if (ageMs <= MODEL_MAX_AGE_MS) return persisted;
    // A stale artifact remains diagnostic only while fresh training is attempted.
    persisted.metrics.noEdge = true;
    if ((trainingRetryAfter.get(key) ?? 0) > Date.now()) {
      persisted.metrics.noEdge = true;
      return persisted;
    }
  }
  let flight = trainingFlights.get(key);
  if (!flight) {
    flight = retrainInternal(supabase, pair, timeframe, accessToken);
    trainingFlights.set(key, flight);
  }
  try {
    await flight;
  } catch (error) {
    if (!persisted) throw error;
    // An old artifact may be returned for diagnostics, but it must not authorize
    // directional ML evidence when fresh training cannot be completed.
    persisted.metrics.noEdge = true;
    persisted.loadedAt = Date.now();
    trainingRetryAfter.set(key, Date.now() + MODEL_RETRAIN_RETRY_MS);
    modelStates.set(key, persisted);
    const safePair = pair.replace(/[^A-Z0-9]/g, '_');
    const safeTimeframe = timeframe.replace(/[^a-zA-Z0-9]/g, '_');
    console.warn(`[ml] stale model retained as no-edge for ${safePair} ${safeTimeframe} after retraining failed.`);
    return persisted;
  } finally {
    if (trainingFlights.get(key) === flight) trainingFlights.delete(key);
  }
  trainingRetryAfter.delete(key);
  const trained = modelStates.get(key);
  if (!trained) throw new Error('Model training did not produce a model.');
  return trained;
}

// ---- Feature engineering ----
// The same feature builder is used by training and inference. Intraday models
// consume completed higher-timeframe candles; other supported frames retain v1.
function computeFeatures(
  candles: Candle[],
  timeframe: string,
  higherCandles: Record<string, Candle[]>,
  includeUnlabeledTail = false,
): { features: number[][]; labels: Array<number | null>; sampleIndices: number[]; forwardReturns: number[]; featureNames: string[]; valid: boolean } {
  const options = { predictionHorizon: PRED_HORIZON, minimumMoveAtr: labelAtrMultiple(), includeUnlabeledTail };
  if (requiredMtfTimeframes(timeframe).length) {
    return computeMtfFeatures(candles as MlCandle[], timeframe, higherCandles as Record<string, readonly MlCandle[]>, options);
  }
  return { ...computeMlFeatures(candles as MlCandle[], options), featureNames: [...ML_FEATURE_NAMES] };
}

interface ModelMetrics {
  accuracy: number;
  f1: number;
  samples: number;
  trainAccuracy: number;
  trainF1: number;
  trainSamples: number;
  momentumBaselineAccuracy: number;
  noEdge: boolean;
  baselineComparison: PairedBaselineComparison;
  majorityBaselineComparison: PairedBaselineComparison;
  brierScore?: number;
  logLoss?: number;
  regimeMetrics?: Record<string, { samples: number; accuracy: number; macroF1: number; balancedAccuracy: number; brierScore: number; logLoss: number }>;
  expectedNetReturnPct?: number | null;
  expectedNetReturnSamples?: number;
}

interface StoredModelArtifact {
  symbol: string;
  timeframe: string;
  dataset_id: unknown;
  version: string;
  prediction_horizon: unknown;
  weights: unknown;
  bias: unknown;
  feature_mean: unknown;
  feature_std: unknown;
  training_metrics: unknown;
  test_metrics: unknown;
  momentum_baseline_accuracy: unknown;
  no_edge: unknown;
  return_calibration: unknown;
  data_start: unknown;
  data_end: unknown;
  trained_at: unknown;
  algorithm: unknown;
  feature_schema_version: unknown;
  prediction_schema_version: unknown;
  class_mapping: unknown;
  class_counts: unknown;
  model_family: unknown;
  bias_jsonb: unknown;
  approval_state: unknown;
  probability_temperature: unknown;
  calibrated: unknown;
  calibration_method: unknown;
  calibration_sample_count: unknown;
  calibration_nll_before: unknown;
  calibration_nll_after: unknown;
  cost_assumptions: unknown;
  feature_names: unknown;
}

function numberArray(value: unknown): number[] | undefined {
  return Array.isArray(value) && value.every((item) => typeof item === 'number' && Number.isFinite(item)) ? value : undefined;
}

function storedMetrics(value: unknown): { accuracy: number; f1: number; samples: number; brierScore?: number; logLoss?: number } | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const metrics = value as Record<string, unknown>;
  if (typeof metrics.accuracy !== 'number' || !Number.isFinite(metrics.accuracy)
    || typeof metrics.f1 !== 'number' || !Number.isFinite(metrics.f1)
    || metrics.accuracy < 0 || metrics.accuracy > 1 || metrics.f1 < 0 || metrics.f1 > 1
    || typeof metrics.samples !== 'number' || !Number.isInteger(metrics.samples) || metrics.samples <= 0
    || (metrics.brierScore !== undefined && (typeof metrics.brierScore !== 'number' || !Number.isFinite(metrics.brierScore) || metrics.brierScore < 0 || metrics.brierScore > 2))
    || (metrics.logLoss !== undefined && (typeof metrics.logLoss !== 'number' || !Number.isFinite(metrics.logLoss) || metrics.logLoss < 0))) return undefined;
  return {
    accuracy: metrics.accuracy,
    f1: metrics.f1,
    samples: metrics.samples,
    ...(typeof metrics.brierScore === 'number' ? { brierScore: metrics.brierScore } : {}),
    ...(typeof metrics.logLoss === 'number' ? { logLoss: metrics.logLoss } : {}),
  };
}

function storedBaselineComparison(value: unknown): PairedBaselineComparison | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const comparison = value as Record<string, unknown>;
  const numericValues = ['modelWins', 'baselineWins', 'discordantPairs', 'modelAccuracy', 'baselineAccuracy', 'modelWinsLowerBound'];
  if (numericValues.some((key) => typeof comparison[key] !== 'number' || !Number.isFinite(comparison[key]))) return undefined;
  if (!Number.isInteger(comparison.modelWins) || Number(comparison.modelWins) < 0
    || !Number.isInteger(comparison.baselineWins) || Number(comparison.baselineWins) < 0
    || comparison.discordantPairs !== Number(comparison.modelWins) + Number(comparison.baselineWins)
    || Number(comparison.modelAccuracy) < 0 || Number(comparison.modelAccuracy) > 1
    || Number(comparison.baselineAccuracy) < 0 || Number(comparison.baselineAccuracy) > 1
    || Number(comparison.modelWinsLowerBound) < 0 || Number(comparison.modelWinsLowerBound) > 1
    || typeof comparison.beatsBaseline !== 'boolean') return undefined;
  return value as PairedBaselineComparison;
}

function storedCalibration(value: unknown): ReturnCalibrationBucket[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const valid = value.every((item) => {
    if (!item || typeof item !== 'object') return false;
    const bucket = item as Record<string, unknown>;
    return typeof bucket.lowerProbability === 'number' && bucket.lowerProbability >= 0 && bucket.lowerProbability <= 1
      && typeof bucket.upperProbability === 'number' && bucket.upperProbability >= bucket.lowerProbability && bucket.upperProbability <= 1
      && typeof bucket.samples === 'number' && Number.isInteger(bucket.samples) && bucket.samples >= 0
      && (bucket.expectedReturnPct === null || (typeof bucket.expectedReturnPct === 'number' && Number.isFinite(bucket.expectedReturnPct)));
  });
  return valid ? value as ReturnCalibrationBucket[] : undefined;
}

function hasVerifiedApprovalEvidence(row: StoredModelArtifact, baselineComparison: PairedBaselineComparison | undefined, majorityBaselineComparison: PairedBaselineComparison | undefined): boolean {
  return baselineComparison?.beatsBaseline === true
    && majorityBaselineComparison?.beatsBaseline === true
    && evaluateModelApproval(row).approved;
}

async function loadPersistedModel(supabase: SupabaseClient, pair: string, timeframe: string): Promise<ModelState | undefined> {
  const baseQuery = () => supabase.from('ml_model_artifacts').select('*')
    .eq('symbol', pair).eq('timeframe', timeframe).eq('algorithm', 'softmax-regression-v2')
    .eq('prediction_schema_version', PREDICTION_SCHEMA_VERSION)
    .eq('model_family', 'softmax-regression-v2')
    .eq('feature_schema_version', featureSchemaForTimeframe(timeframe)).eq('prediction_horizon', PRED_HORIZON);
  // The latest append-only deployment event is the authoritative active version.
  const { data: deployment, error: deploymentError } = await supabase.from('ml_model_deployment_events')
    .select('model_version').eq('symbol', pair).eq('timeframe', timeframe)
    .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(1).maybeSingle();
  if (deploymentError) throw new Error(`Could not load ML deployment history: ${deploymentError.message}`);
  const deployedVersion = typeof deployment?.model_version === 'string' ? deployment.model_version : undefined;
  let deployedArtifact: Record<string, unknown> | null = null;
  if (deployedVersion) {
    const { data, error } = await baseQuery().eq('version', deployedVersion).maybeSingle();
    if (error || !data) throw new Error('The active ML deployment points to an unavailable model artifact.');
    deployedArtifact = data as unknown as Record<string, unknown>;
  }
  // Legacy approved artifacts remain a fallback for installations without deployment events.
  const approved = deployedArtifact ? { data: deployedArtifact, error: null } : await baseQuery()
    .eq('approval_state', 'approved').eq('calibrated', true).eq('no_edge', false)
    .order('trained_at', { ascending: false }).limit(1).maybeSingle();
  if (approved.error) throw new Error(`Could not load approved ML model: ${approved.error.message}`);
  const latest = approved.data ? approved : await baseQuery().in('approval_state', ['candidate', 'no_edge'])
    .order('trained_at', { ascending: false }).limit(1).maybeSingle();
  if (latest.error) throw new Error(`Could not load persisted ML model: ${latest.error.message}`);
  const data = latest.data;
  if (!data) return undefined;
  const row = data as unknown as StoredModelArtifact;
  const deployed = deployedVersion !== undefined && row.version === deployedVersion;
  const weightsValue = row.weights;
  const featureNames = featureNamesForTimeframe(timeframe);
  const storedFeatureNames = Array.isArray(row.feature_names) && row.feature_names.every((name) => typeof name === 'string')
    ? row.feature_names as string[] : undefined;
  const weights = Array.isArray(weightsValue)
    && weightsValue.length === 3
    && weightsValue.every((rowWeights) => Array.isArray(rowWeights) && rowWeights.length === featureNames.length
      && rowWeights.every((value) => typeof value === 'number' && Number.isFinite(value)))
    ? weightsValue as number[][] : undefined;
  const mean = numberArray(row.feature_mean);
  const std = numberArray(row.feature_std);
  const bias = Array.isArray(row.bias_jsonb)
    && row.bias_jsonb.length === 3
    && row.bias_jsonb.every((value) => typeof value === 'number' && Number.isFinite(value))
    ? row.bias_jsonb as number[] : undefined;
  const train = storedMetrics(row.training_metrics);
  const test = storedMetrics(row.test_metrics);
  const baselineComparison = storedBaselineComparison((row.test_metrics as Record<string, unknown> | null)?.baselineComparison);
  const majorityBaselineComparison = storedBaselineComparison((row.test_metrics as Record<string, unknown> | null)?.majorityBaselineComparison);
  // Older artifacts may predate the majority-class benchmark. They remain usable
  // for diagnostics, but cannot retain an approved/no-edge-clear state.
  const missingMajorityBenchmark = majorityBaselineComparison === undefined;
  const safeMajorityBaselineComparison: PairedBaselineComparison = majorityBaselineComparison ?? {
    modelWins: 0, baselineWins: 0, discordantPairs: 0, modelAccuracy: 0, baselineAccuracy: 0,
    modelWinsLowerBound: 0, beatsBaseline: false,
  };
  const approvalEvidenceValid = hasVerifiedApprovalEvidence(row, baselineComparison, majorityBaselineComparison);
  const legacyApprovalDowngraded = row.approval_state === 'approved' && !approvalEvidenceValid;
  const calibration = storedCalibration(row.return_calibration);
  const baseline = Number(row.momentum_baseline_accuracy);
  const dataStart = Number(row.data_start);
  const dataEnd = Number(row.data_end);
  const trainingDatasetId = typeof row.dataset_id === 'string' ? row.dataset_id : '';
  if (row.algorithm !== 'softmax-regression-v2' || row.prediction_schema_version !== PREDICTION_SCHEMA_VERSION
    || row.model_family !== 'softmax-regression-v2' || row.feature_schema_version !== featureSchemaForTimeframe(timeframe)
    || !storedFeatureNames || JSON.stringify(storedFeatureNames) !== JSON.stringify(featureNames)
    || Number(row.prediction_horizon) !== PRED_HORIZON || typeof row.version !== 'string'
    || !weights || !bias || !mean || !std || mean.length !== featureNames.length || mean.length !== std.length
    || std.some((value) => value <= 0)
    || !train || !test || !baselineComparison || !Number.isFinite(baseline) || baseline < 0 || baseline > 1
    || typeof row.no_edge !== 'boolean' || !calibration
    || typeof row.approval_state !== 'string' || !['candidate', 'approved', 'rejected', 'no_edge'].includes(row.approval_state)
    || typeof row.calibrated !== 'boolean'
    || typeof row.probability_temperature !== 'number' || !Number.isFinite(row.probability_temperature) || row.probability_temperature <= 0
    || (row.calibrated && (typeof row.calibration_method !== 'string' || row.calibration_method.length === 0 || typeof row.calibration_sample_count !== 'number' || row.calibration_sample_count < 100))
    || (deployed && (!approvalEvidenceValid || missingMajorityBenchmark))
    || !trainingDatasetId
    || !Number.isFinite(dataStart) || !Number.isFinite(dataEnd) || dataEnd < dataStart
    || typeof row.trained_at !== 'string') throw new Error('Persisted ML model artifact failed schema validation.');
  const persistedTestMetricValues = row.test_metrics as Record<string, unknown>;
  const metrics: ModelMetrics = {
    accuracy: test.accuracy, f1: test.f1, samples: test.samples,
    trainAccuracy: train.accuracy, trainF1: train.f1, trainSamples: train.samples,
    momentumBaselineAccuracy: baseline, noEdge: row.no_edge || !baselineComparison.beatsBaseline || !safeMajorityBaselineComparison.beatsBaseline || legacyApprovalDowngraded, baselineComparison, majorityBaselineComparison: safeMajorityBaselineComparison,
    ...(test.brierScore !== undefined ? { brierScore: test.brierScore } : {}),
    ...(test.logLoss !== undefined ? { logLoss: test.logLoss } : {}),
    ...(persistedTestMetricValues.regimeMetrics && typeof persistedTestMetricValues.regimeMetrics === 'object'
      ? { regimeMetrics: persistedTestMetricValues.regimeMetrics as ModelMetrics['regimeMetrics'] } : {}),
    expectedNetReturnPct: typeof persistedTestMetricValues.expectedNetReturnPct === 'number'
      ? persistedTestMetricValues.expectedNetReturnPct : null,
    expectedNetReturnSamples: typeof persistedTestMetricValues.expectedNetReturnSamples === 'number'
      ? persistedTestMetricValues.expectedNetReturnSamples : 0,
  };
  return {
    weights, mean, std, bias, metrics, returnCalibration: calibration,
    trainedAt: row.trained_at, dataRange: { start: dataStart, end: dataEnd },
    version: row.version, pair, timeframe, trainingDatasetId, featureSchemaVersion: featureSchemaForTimeframe(timeframe), featureNames,
    probabilityTemperature: row.probability_temperature, calibrated: row.calibrated,
    calibrationMethod: typeof row.calibration_method === 'string' ? row.calibration_method : null,
    approvalState: missingMajorityBenchmark || legacyApprovalDowngraded ? 'candidate' : deployed ? 'approved' : row.approval_state, loadedAt: Date.now(),
  };
}

// ---- Three-class softmax regression ----
// The shared implementation provides standardized features, inverse-frequency
// training weights, and numerically stable probability normalization.

// ---- Data fetching ----
// Routes through the backend market data service so ML predictions use the same
// provider (Massive/Twelve Data) as the UI, not a separate legacy feed.
async function fetchCandles(symbol: string, timeframe: string, limit: number, accessToken: string): Promise<{ candles: Candle[]; provider: string; quoteCurrency: string; sourceInstrument: string; datasetId: string }> {
  if (!BACKEND_URL) throw new Error('Market data service is not configured.');
  const maintenanceKey = maintenanceApiKey();
  const maintenanceRequest = !accessToken && Boolean(maintenanceKey);
  if (!accessToken && !maintenanceKey) throw new Error('ML service maintenance key is not configured.');
  const endpoint = maintenanceRequest ? 'internal/ml/candles' : 'market/candles';
  const url = `${BACKEND_URL}/api/v1/${endpoint}/${encodeURIComponent(symbol)}?timeframe=${encodeURIComponent(timeframe)}&limit=${limit}`;
  const headers = maintenanceRequest
    ? { 'x-ml-service-key': maintenanceKey! }
    : { Authorization: `Bearer ${accessToken}` };
  let res: Response;
  try {
    res = await fetch(url, { headers, signal: AbortSignal.timeout(30_000) });
  } catch {
    throw new MarketDataServiceError(502);
  }
  const { payload } = await readJsonSafe<{ candles: Candle[]; dataset: { id: string; provider: string; quoteCurrency: string; sourceInstrument: string } }>(res);
  if (!res.ok) throw new MarketDataServiceError(res.status === 429 ? 429 : res.status === 400 || res.status === 403 ? res.status : 502);
  if (!payload || !Array.isArray(payload.candles) || !payload.dataset
    || ['id', 'provider', 'quoteCurrency', 'sourceInstrument'].some((field) => typeof payload.dataset[field as keyof typeof payload.dataset] !== 'string')) {
    throw new MarketDataServiceError(502);
  }
  return {
    candles: payload.candles,
    provider: payload.dataset.provider,
    quoteCurrency: payload.dataset.quoteCurrency,
    sourceInstrument: payload.dataset.sourceInstrument,
    datasetId: payload.dataset.id,
  };
}

interface FeatureDataset {
  candles: Candle[];
  higherCandles: Record<string, Candle[]>;
  provider: string;
  quoteCurrency: string;
  sourceInstrument: string;
  providerDatasetId: string;
  featureDatasetId: string;
}

async function fetchFeatureDataset(symbol: string, timeframe: string, limit: number, accessToken: string): Promise<FeatureDataset> {
  const base = await fetchCandles(symbol, timeframe, limit, accessToken);
  const candles = selectClosedCandles(base.candles, timeframe as Timeframe, Date.now());
  const higherCandles: Record<string, Candle[]> = {};
  const higherSeries: Array<{ timeframe: string; candles: Candle[] }> = [];
  for (const higherTimeframe of requiredMtfTimeframes(timeframe)) {
    const higher = await fetchCandles(symbol, higherTimeframe, 1000, accessToken);
    if (higher.provider !== base.provider || higher.sourceInstrument !== base.sourceInstrument
      || higher.quoteCurrency !== base.quoteCurrency) {
      throw new Error('Multi-timeframe datasets must use the same provider and instrument mapping.');
    }
    const closed = selectClosedCandles(higher.candles, higherTimeframe as Timeframe, Date.now());
    if (closed.length < 60) throw new Error(`Insufficient completed ${higherTimeframe} history for MTF features.`);
    higherCandles[higherTimeframe] = closed;
    higherSeries.push({ timeframe: higherTimeframe, candles: closed });
  }
  const featureSchemaVersion = featureSchemaForTimeframe(timeframe);
  const featureDatasetId = await fingerprintFeatureDataset(symbol, timeframe, candles, higherSeries, featureSchemaVersion);
  return {
    candles, higherCandles, provider: base.provider, quoteCurrency: base.quoteCurrency,
    sourceInstrument: base.sourceInstrument, providerDatasetId: base.datasetId, featureDatasetId,
  };
}

// ---- Rate limiting (durable via Supabase table) ----
async function checkRate(supabase: SupabaseClient, key: string, maxPerMin: number): Promise<boolean> {
  const { data, error } = await supabase.rpc('consume_ml_rate_limit', {
    p_key: key,
    p_max_requests: maxPerMin,
  });
  if (error) throw new Error(`ML rate-limit check failed: ${error.message}`);
  return data === true;
}

// ---- Auth ----
function authorized(req: Request): boolean {
  const key = req.headers.get('x-api-key');
  const configuredKey = maintenanceApiKey();
  return configuredKey !== null && key !== null && key.length === configuredKey.length && key === configuredKey;
}

async function authenticatedUser(req: Request): Promise<string | null> {
  const authorization = req.headers.get('Authorization');
  if (!authorization?.startsWith('Bearer ')) return null;

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL') ?? '',
    Deno.env.get('SUPABASE_ANON_KEY') ?? '',
  );
  const accessToken = authorization.slice('Bearer '.length);
  const { data: { user }, error } = await supabase.auth.getUser(accessToken);
  return !error && user ? user.id : null;
}

// ---- Main handler ----
Deno.serve(async (req: Request) => {
  const configuredOrigins = Deno.env.get('CORS_ORIGIN') ?? '';
  const allowLoopbackPorts = Deno.env.get('ML_FUNCTION_ENV') === 'development';
  const origin = resolveCorsOrigin(req.headers.get('origin'), configuredOrigins, allowLoopbackPorts);
  const headers = corsHeaders(origin);

  // Server-to-server requests may omit Origin; browser origins still require the allowlist.
  if (req.method === 'OPTIONS') return new Response(null, { status: origin ? 204 : 403, headers });
  if (req.headers.has('origin') && !origin) return jsonResponse({ error: 'Origin not allowed' }, 403, headers);

  try {
    const url = new URL(req.url);
    const path = url.pathname.split('/').pop() ?? '';

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    );

    // /model/status is public (metadata only); artifact weights remain service-role only.
    if (path === 'model-status' || path === 'status') {
      if (req.method !== 'GET') return jsonResponse({ error: 'Method not allowed.' }, 405, headers);
      const pair = url.searchParams.get('pair');
      const timeframe = url.searchParams.get('timeframe');
      if ((pair === null) !== (timeframe === null)) return jsonResponse({ error: 'Pair and timeframe must be supplied together.' }, 400, headers);
      if (pair !== null && (!/^[A-Z0-9]{2,20}$/.test(pair) || !['1m', '3m', '5m', '15m', '30m', '1h', '4h', '1d', '1w', '1M'].includes(timeframe ?? ''))) {
        return jsonResponse({ error: 'A valid pair and timeframe are required.' }, 400, headers);
      }
      const cachedModelState = pair && timeframe
        ? modelStates.get(modelKey(pair, timeframe))
        : undefined;
      const modelState = cachedModelState && Date.now() - cachedModelState.loadedAt < MODEL_CACHE_TTL_MS ? cachedModelState : undefined;
      let artifact: Record<string, unknown> | null = null;
      let artifactIsDeployed = false;
      if (!modelState) {
        const selectArtifact = () => supabase.from('ml_model_artifacts')
          .select('symbol,timeframe,version,trained_at,data_start,data_end,dataset_id,training_metrics,test_metrics,momentum_baseline_accuracy,no_edge,prediction_schema_version,class_counts,model_family,approval_state,feature_schema_version,calibrated,cost_assumptions')
          .eq('algorithm', 'softmax-regression-v2').eq('prediction_schema_version', PREDICTION_SCHEMA_VERSION)
          .eq('model_family', 'softmax-regression-v2').eq('prediction_horizon', PRED_HORIZON);
        const applyArtifactScope = (query: ReturnType<typeof selectArtifact>) => pair && timeframe
          ? query.eq('symbol', pair).eq('timeframe', timeframe).eq('feature_schema_version', featureSchemaForTimeframe(timeframe))
          : query;
        let deploymentQuery = supabase.from('ml_model_deployment_events').select('symbol,timeframe,model_version');
        if (pair && timeframe) deploymentQuery = deploymentQuery.eq('symbol', pair).eq('timeframe', timeframe);
        const { data: deployment, error: deploymentError } = await deploymentQuery
          .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(1).maybeSingle();
        if (deploymentError) return jsonResponse({ error: 'Model deployment status is temporarily unavailable.' }, 503, headers);
        if (typeof deployment?.model_version === 'string' && typeof deployment.symbol === 'string'
          && typeof deployment.timeframe === 'string') {
          const { data, error } = await selectArtifact().eq('symbol', deployment.symbol)
            .eq('timeframe', deployment.timeframe).eq('feature_schema_version', featureSchemaForTimeframe(deployment.timeframe))
            .eq('version', deployment.model_version).maybeSingle();
          if (error || !data) return jsonResponse({ error: 'The active model deployment is unavailable.' }, 503, headers);
          artifact = data as Record<string, unknown>;
          artifactIsDeployed = true;
        }
        if (!artifact) {
          const { data: approvedArtifact, error: approvedError } = await applyArtifactScope(selectArtifact())
            .eq('approval_state', 'approved').eq('calibrated', true).eq('no_edge', false)
            .order('trained_at', { ascending: false }).limit(1).maybeSingle();
          if (approvedError) return jsonResponse({ error: 'Model status is temporarily unavailable.' }, 503, headers);
          if (approvedArtifact) {
            artifact = approvedArtifact as Record<string, unknown>;
          } else {
            const { data, error } = await applyArtifactScope(selectArtifact()).in('approval_state', ['candidate', 'no_edge'])
              .order('trained_at', { ascending: false }).limit(1).maybeSingle();
            if (error) return jsonResponse({ error: 'Model status is temporarily unavailable.' }, 503, headers);
            artifact = data as Record<string, unknown> | null;
          }
        }
      }
      const artifactTestMetrics = artifact?.test_metrics && typeof artifact.test_metrics === 'object'
        ? artifact.test_metrics as Record<string, unknown> : null;
      const artifactBaselineComparison = storedBaselineComparison(artifactTestMetrics?.baselineComparison);
      const artifactMajorityBaselineComparison = storedBaselineComparison(artifactTestMetrics?.majorityBaselineComparison);
      const artifactHasBothBenchmarks = artifactBaselineComparison?.beatsBaseline === true
        && artifactMajorityBaselineComparison?.beatsBaseline === true;
      const artifactHasVerifiedApproval = Boolean(artifact
        && hasVerifiedApprovalEvidence(artifact as unknown as StoredModelArtifact, artifactBaselineComparison, artifactMajorityBaselineComparison));
      const modelMetrics = modelState?.metrics ?? (artifact ? {
        accuracy: artifactTestMetrics?.accuracy,
        f1: artifactTestMetrics?.f1,
        samples: artifactTestMetrics?.samples,
        brierScore: artifactTestMetrics?.brierScore,
        logLoss: artifactTestMetrics?.logLoss,
        regimeMetrics: artifactTestMetrics?.regimeMetrics,
        expectedNetReturnPct: artifactTestMetrics?.expectedNetReturnPct,
        expectedNetReturnSamples: artifactTestMetrics?.expectedNetReturnSamples,
        trainAccuracy: artifact.training_metrics && (artifact.training_metrics as Record<string, unknown>).accuracy,
        trainF1: artifact.training_metrics && (artifact.training_metrics as Record<string, unknown>).f1,
        trainSamples: artifact.training_metrics && (artifact.training_metrics as Record<string, unknown>).samples,
        momentumBaselineAccuracy: Number(artifact.momentum_baseline_accuracy),
        noEdge: artifact.no_edge !== false || !artifactHasBothBenchmarks,
        baselineComparison: artifactBaselineComparison,
        majorityBaselineComparison: artifactMajorityBaselineComparison,
      } : null);
      const noEdge = modelState?.metrics.noEdge ?? (artifact ? artifact.no_edge !== false || !artifactHasBothBenchmarks : undefined);
      const approved = modelState
        ? modelState.approvalState === 'approved' && modelState.calibrated && !modelState.metrics.noEdge
        : (artifactIsDeployed || artifact?.approval_state === 'approved')
          && artifact?.calibrated === true && !noEdge && artifactHasVerifiedApproval;
      return jsonResponse({
        trained: Boolean(modelState || artifact),
        version: modelState?.version ?? artifact?.version ?? 'untrained',
        trainedAt: modelState?.trainedAt ?? artifact?.trained_at ?? null,
        metrics: modelMetrics,
        edgeStatus: noEdge === undefined ? 'untrained' : (noEdge ? 'no-edge' : approved ? 'approved' : 'candidate'),
        dataRange: modelState?.dataRange ?? (artifact ? { start: artifact.data_start, end: artifact.data_end } : null),
        pair: modelState?.pair ?? artifact?.symbol ?? pair ?? null,
        timeframe: modelState?.timeframe ?? artifact?.timeframe ?? timeframe ?? null,
        trainingDatasetId: modelState?.trainingDatasetId ?? (typeof artifact?.dataset_id === 'string' ? artifact.dataset_id : null),
        availableModels: [...modelStates.values()].map(({ pair: modelPair, timeframe: modelTimeframe, version }) => ({ pair: modelPair, timeframe: modelTimeframe, version })),
        horizon: PRED_HORIZON,
      }, 200, headers);
    }

    if (path === 'predict' && req.method === 'POST') {
      const maintenanceAuthorized = authorized(req);
      const userId = maintenanceAuthorized ? null : await authenticatedUser(req);
      if (!userId && !maintenanceAuthorized) {
        console.warn(`[ml] unauthenticated prediction attempt from ${req.headers.get('x-forwarded-for') ?? 'unknown'}`);
        return jsonResponse({ error: 'Authentication required' }, 401, headers);
      }
      const parsedRequest = await readJsonRequest<{ pair?: unknown; timeframe?: unknown; trainIfMissing?: unknown; expectedCandles?: unknown }>(req, MAX_ML_REQUEST_BYTES);
      if (!parsedRequest.ok) return jsonResponse({ error: parsedRequest.status === 413 ? 'Request body is too large.' : 'A valid JSON request body is required.' }, parsedRequest.status, headers);
      if (!parsedRequest.value || typeof parsedRequest.value !== 'object' || Array.isArray(parsedRequest.value)) {
        return jsonResponse({ error: 'A valid JSON object is required.' }, 400, headers);
      }
      const { pair, timeframe, trainIfMissing, expectedCandles } = parsedRequest.value;
      if (typeof pair !== 'string' || !/^[A-Z0-9]{2,20}$/.test(pair)
        || typeof timeframe !== 'string' || !['1m', '3m', '5m', '15m', '30m', '1h', '4h', '1d', '1w', '1M'].includes(timeframe)
        || (trainIfMissing !== undefined && typeof trainIfMissing !== 'boolean')
        || (expectedCandles !== undefined && (!Array.isArray(expectedCandles) || expectedCandles.length < 60 || expectedCandles.length > 1000))) {
        return jsonResponse({ error: 'A valid pair, timeframe and optional training flag are required' }, 400, headers);
      }
      const allowTraining = trainIfMissing !== false;
      // Separate user and service buckets so autonomous inference cannot consume one user's quota.
      if (!(await checkRate(supabase, userId ? `predict-${userId}` : 'predict-service', userId ? 30 : 90))) {
        return jsonResponse({ error: 'Rate limit exceeded' }, 429, headers);
      }
      const authHeader = req.headers.get('Authorization') ?? '';
      const token = userId ? authHeader.slice('Bearer '.length) : '';
      const featureDataset = await fetchFeatureDataset(pair, timeframe, Array.isArray(expectedCandles) ? expectedCandles.length : 1000, token);
      const { candles, higherCandles, provider, quoteCurrency, providerDatasetId, featureDatasetId } = featureDataset;
      const datasetId = await fingerprintCandleDataset(pair, timeframe, candles);
      if (expectedCandles !== undefined) {
        let requestedDatasetId: string;
        try {
          requestedDatasetId = await fingerprintCandleDataset(pair, timeframe, expectedCandles as Candle[]);
        } catch {
          return jsonResponse({ error: 'The supplied chart candle series is invalid.' }, 400, headers);
        }
        if (requestedDatasetId !== datasetId) {
          return jsonResponse({ error: 'Prediction candle series does not match the verified provider chart dataset.' }, 409, headers);
        }
      }
      let modelState: ModelState | undefined;
      if (allowTraining) {
        modelState = await ensureModel(supabase, pair, timeframe, token);
      } else {
        modelState = await loadPersistedModel(supabase, pair, timeframe);
        if (!modelState) return jsonResponse({ error: 'No trained model is available for this instrument and timeframe.' }, 404, headers);
        if (Date.now() - Date.parse(modelState.trainedAt) > MODEL_MAX_AGE_MS) modelState.metrics.noEdge = true;
        modelStates.set(modelKey(pair, timeframe), modelState);
      }
      if (!modelState) return jsonResponse({ error: 'A trained model is unavailable.' }, 503, headers);
      const { features, featureNames, valid } = computeFeatures(candles, timeframe, higherCandles, true);
      if (!valid || features.length === 0) return jsonResponse({ error: 'Insufficient data' }, 422, headers);
      if (JSON.stringify(featureNames) !== JSON.stringify(modelState.featureNames)) {
        return jsonResponse({ error: 'Model and inference feature contracts do not match.' }, 409, headers);
      }
      const last = features[features.length - 1];
      const rawProbabilities = predictSoftmax({
        schemaVersion: PREDICTION_SCHEMA_VERSION,
        featureSchemaVersion: modelState.featureSchemaVersion,
        classMapping: ['SELL', 'NO_TRADE', 'BUY'],
        weights: modelState.weights,
        bias: modelState.bias,
        mean: modelState.mean,
        std: modelState.std,
        classCounts: [0, 0, 0],
      }, last);
      const probabilities = modelState.calibrated
        ? applyTemperatureScaling(rawProbabilities, modelState.probabilityTemperature)
        : rawProbabilities;
      const classIndex = probabilities.indexOf(Math.max(...probabilities));
      const prediction = classIndex === 0 ? 'SELL' : classIndex === 2 ? 'BUY' : 'NO_TRADE';
      const probability = probabilities[classIndex]!;
      const calibratedMove = calibratedExpectedMove(probabilities[2]!, modelState.returnCalibration);
      const expectedMovePct = calibratedMove === null ? null : Number(calibratedMove.toFixed(2));
      const confidence = 'low' as const;

      const out = {
        pair,
        timeframe,
        prediction,
        schema_version: PREDICTION_SCHEMA_VERSION,
        feature_schema_version: modelState.featureSchemaVersion,
        probabilities: { sell: Number(probabilities[0]!.toFixed(6)), no_trade: Number(probabilities[1]!.toFixed(6)), buy: Number(probabilities[2]!.toFixed(6)) },
        probability: Number(probability.toFixed(6)),
        directional_probability: Number((prediction === 'SELL' ? probabilities[0]! : prediction === 'BUY' ? probabilities[2]! : probabilities[1]! ).toFixed(6)),
        calibrated: modelState.calibrated,
        calibration_method: modelState.calibrationMethod,
        probability_calibrated: modelState.calibrated,
        expected_move_pct: expectedMovePct,
        expected_move_calibrated: expectedMovePct !== null,
        model_version: modelState.version,
        training_dataset_id: modelState.trainingDatasetId,
        edge_status: modelState.metrics.noEdge ? 'no-edge' : modelState.approvalState === 'approved' && modelState.calibrated ? 'approved' : 'candidate',
        momentum_baseline_accuracy: modelState.metrics.momentumBaselineAccuracy,
        confidence,
        dataProvider: provider,
        quoteCurrency,
        dataset_id: datasetId,
        provider_dataset_id: providerDatasetId,
        feature_dataset_id: featureDatasetId,
        feature_snapshot: Object.fromEntries(featureNames.map((name, index) => [name, last[index]!])),
        data_end: candles.at(-1)?.time,
        data_fetched_at: Date.now(),
        prediction_timestamp: new Date().toISOString(),
        regime: null,
        higher_timeframe_alignment: 'unavailable',
        expected_gross_return_pct: expectedMovePct,
        estimated_cost_pct: null,
        expected_net_return_pct: null,
        abstention_reasons: modelState.metrics.noEdge
          ? ['no-validated-edge']
          : !modelState.calibrated ? ['probability-calibration-unavailable']
            : modelState.approvalState !== 'approved' ? ['model-not-approved'] : [],
      };
      // Cache prediction durably.
      const { error: predictionCacheError } = await supabase.from('ml_predictions').upsert({
        symbol: pair, timeframe, prediction, probability,
        expected_move_pct: expectedMovePct, model_version: modelState.version, confidence,
        payload: out,
      }, { onConflict: 'symbol,timeframe' });
      if (predictionCacheError) {
        console.error('[ml] prediction cache persistence failed:', predictionCacheError.message);
        return jsonResponse({ error: 'Prediction could not be persisted.' }, 503, headers);
      }

      // Keep an immutable observation for every distinct model/data/candle prediction.
      // The latest-value ml_predictions table remains a cache; it is not the learning ledger.
      const predictionCandle = candles.at(-1);
      const predictionTime = typeof out.prediction_timestamp === 'string' ? out.prediction_timestamp : null;
      const featureSnapshot = out.feature_snapshot as Record<string, number> | undefined;
      const probabilitiesSnapshot = out.probabilities as { buy?: number; sell?: number; no_trade?: number } | undefined;
      if (!predictionCandle || !predictionTime || !featureSnapshot || !probabilitiesSnapshot
        || !Number.isFinite(predictionCandle.close) || predictionCandle.close <= 0) {
        console.error('[ml] prediction observation is missing required outcome lineage.');
        return jsonResponse({ error: 'Prediction outcome lineage is incomplete.' }, 503, headers);
      }
      // Match computeMlFeatures exactly: the label threshold is the model's
      // Wilder ATR(14) feature multiplied by minimumMoveAtr.
      const atr14Pct = Number(featureSnapshot.atr14Pct);
      if (!Number.isFinite(atr14Pct) || atr14Pct < 0) {
        return jsonResponse({ error: 'Prediction ATR threshold is unavailable.' }, 503, headers);
      }
      const neutralThresholdPct = atr14Pct * labelAtrMultiple() * 100;
      const observationKey = [pair, timeframe, predictionCandle.time, modelState.version, featureDatasetId].join(':');
      const { error: observationError } = await supabase.from('ml_prediction_observations').upsert({
        observation_key: observationKey,
        symbol: pair,
        timeframe,
        prediction_timestamp: predictionTime,
        data_end: predictionCandle.time,
        prediction_horizon_bars: PRED_HORIZON,
        reference_price: predictionCandle.close,
        neutral_threshold_pct: neutralThresholdPct,
        predicted_class: out.prediction,
        probabilities: probabilitiesSnapshot,
        feature_snapshot: featureSnapshot,
        schema_version: PREDICTION_SCHEMA_VERSION,
        feature_schema_version: modelState.featureSchemaVersion,
        feature_dataset_id: featureDatasetId,
        model_version: modelState.version,
        training_dataset_id: modelState.trainingDatasetId,
        dataset_id: datasetId,
        provider,
        data_fetched_at: new Date(Number(out.data_fetched_at)).toISOString(),
      }, { onConflict: 'observation_key', ignoreDuplicates: true });
      if (observationError) {
        console.error('[ml] immutable prediction observation persistence failed:', observationError.message);
        return jsonResponse({ error: 'Prediction learning record could not be persisted.' }, 503, headers);
      }
      return jsonResponse(out, 200, headers);
    }

    if (path === 'retrain' && req.method === 'POST') {
      if (!authorized(req)) {
        return jsonResponse({ error: 'Unauthorized' }, 401, headers);
      }
      if (!(await checkRate(supabase, 'retrain', 2))) return jsonResponse({ error: 'Rate limit exceeded' }, 429, headers);
      const parsedRequest = await readJsonRequest<{ pair?: unknown; timeframe?: unknown; executionCosts?: unknown; retrainReason?: unknown }>(req, MAX_ML_REQUEST_BYTES);
      if (!parsedRequest.ok) return jsonResponse({ error: parsedRequest.status === 413 ? 'Request body is too large.' : 'A valid JSON request body is required.' }, parsedRequest.status, headers);
      if (!parsedRequest.value || typeof parsedRequest.value !== 'object' || Array.isArray(parsedRequest.value)) {
        return jsonResponse({ error: 'A valid JSON object is required.' }, 400, headers);
      }
      const requestBody = parsedRequest.value;
      const pair = requestBody.pair;
      const timeframe = requestBody.timeframe ?? '4h';
      if (typeof pair !== 'string' || !/^[A-Z0-9]{2,20}$/.test(pair)
        || typeof timeframe !== 'string' || !['1m', '3m', '5m', '15m', '30m', '1h', '4h', '1d', '1w', '1M'].includes(timeframe)) {
        return jsonResponse({ error: 'A valid pair and timeframe are required' }, 400, headers);
      }
      // This endpoint is authorized by the dedicated x-api-key. The Authorization
      // bearer is only the Supabase gateway JWT (often the anon key), not a user token.
      // Pass no user token so fetchCandles uses the protected backend maintenance route.
      let executionCosts: ExecutionCostAssumptions | undefined;
      if (requestBody.executionCosts !== undefined) {
        const suppliedCosts = requestBody.executionCosts && typeof requestBody.executionCosts === 'object' && !Array.isArray(requestBody.executionCosts)
          ? requestBody.executionCosts as Record<string, unknown> : null;
        const values = suppliedCosts ? [suppliedCosts.feeRatePerSide, suppliedCosts.spreadRateRoundTrip, suppliedCosts.slippageRatePerSide] : [];
        if (!suppliedCosts || values.some((value) => typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value >= 1)) {
          return jsonResponse({ error: 'Execution costs must include valid per-side fee/slippage and full round-trip spread fractions.' }, 400, headers);
        }
        executionCosts = {
          feeRatePerSide: suppliedCosts.feeRatePerSide as number,
          spreadRateRoundTrip: suppliedCosts.spreadRateRoundTrip as number,
          slippageRatePerSide: suppliedCosts.slippageRatePerSide as number,
        };
      }
      const retrainReason = typeof requestBody.retrainReason === 'string' ? requestBody.retrainReason.trim() : undefined;
      if (retrainReason !== undefined && (retrainReason.length < 3 || retrainReason.length > 300)) {
        return jsonResponse({ error: 'Retraining reason must contain 3–300 characters.' }, 400, headers);
      }
      const result = await retrainInternal(supabase, pair, timeframe, undefined, executionCosts, retrainReason);
      return jsonResponse(result, 200, headers);
    }

    return jsonResponse({ error: 'Not found' }, 404, headers);
  } catch (err) {
    if (err instanceof Error && err.message === 'Market data service is not configured.') {
      console.error('[ml] market data backend URL is not configured');
      return jsonResponse({ error: 'Market data service not configured.' }, 503, headers);
    }
    if (err instanceof MarketDataServiceError) {
      const status = err.status === 429 ? 429 : err.status === 400 || err.status === 403 ? err.status : 502;
      console.warn('[ml] market data service request failed:', status);
      return jsonResponse({ error: status === 429 ? 'Market data provider rate limit exceeded.' : status === 403 ? 'Market access is disabled.' : 'Market data unavailable.' }, status, headers);
    }
    console.error('[ml]', err);
    return jsonResponse({ error: 'Internal error' }, 500, headers);
  }
});

function jsonResponse(body: unknown, status: number, headers: Record<string, string>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...headers, 'Content-Type': 'application/json' },
  });
}

interface ModelMetrics {
  accuracy: number;
  f1: number;
  samples: number;
  trainAccuracy: number;
  trainF1: number;
  trainSamples: number;
  momentumBaselineAccuracy: number;
  noEdge: boolean;
  baselineComparison: PairedBaselineComparison;
  majorityBaselineComparison: PairedBaselineComparison;
  brierScore?: number;
  logLoss?: number;
  regimeMetrics?: Record<string, { samples: number; accuracy: number; macroF1: number; balancedAccuracy: number; brierScore: number; logLoss: number }>;
  expectedNetReturnPct?: number | null;
  expectedNetReturnSamples?: number;
}

function regimeGroupForFeatures(features: number[], featureNames: string[]): string {
  const trendIndex = featureNames.indexOf('regimeTrendDirection');
  const volatilityIndex = featureNames.indexOf('regimeVolatilityRatio');
  if (trendIndex < 0 || volatilityIndex < 0) return 'unclassified';
  const trendDirection = features[trendIndex]!;
  const volatilityRatio = features[volatilityIndex]!;
  const trend = trendDirection > 0 ? 'bullish' : trendDirection < 0 ? 'bearish' : 'ranging';
  const volatility = volatilityRatio >= 1.5 ? 'high-volatility' : 'normal-volatility';
  return `${trend}:${volatility}`;
}

async function retrainInternal(supabase: SupabaseClient, symbol: string, timeframe: string, accessToken?: string, executionCosts?: ExecutionCostAssumptions, retrainReason?: string): Promise<{ ok: boolean; metrics: ModelMetrics; version: string }> {
  // Resolve the current active model even for an admin-triggered retrain that did
  // not arrive through ensureModel; a candidate must not displace a fresh approval.
  const activeModelBeforeRetrain = modelStates.get(modelKey(symbol, timeframe))
    ?? await loadPersistedModel(supabase, symbol, timeframe);
  const featureDataset = await fetchFeatureDataset(symbol, timeframe, 1000, accessToken ?? '');
  const { candles, higherCandles, provider, quoteCurrency, sourceInstrument, featureDatasetId } = featureDataset;
  const { features, labels, sampleIndices, forwardReturns, featureNames, valid } = computeFeatures(candles, timeframe, higherCandles);
  if (!valid) throw new Error('Insufficient data for training');

  // Split by candle time and purge forward-label windows across every boundary.
  const split = purgedChronologicalSplit(sampleIndices, candles.length, PRED_HORIZON);
  const labeled = (indices: number[]) => indices.filter((row) => labels[row] !== null);
  const featuresFor = (indices: number[]) => indices.map((row) => features[row]!);
  const labelsFor = (indices: number[]): number[] => indices.map((row) => {
    const label = labels[row];
    if (label === null || label === undefined) throw new Error('A labeled chronological sample was expected.');
    return label;
  });
  const trainingRows = labeled(split.train);
  const validationRows = split.validation;
  const testRows = labeled(split.test);
  const training = { x: featuresFor(trainingRows), y: labelsFor(trainingRows) };
  const validation = { x: featuresFor(validationRows), returns: validationRows.map((row) => forwardReturns[row]!) };
  const test = { x: featuresFor(testRows), y: labelsFor(testRows) };
  if (training.y.length < 50 || validation.x.length < 10 || test.y.length < 10) {
    throw new Error('Insufficient purged chronological train, validation, or test samples.');
  }

  const trainingRegimeGroups = training.x.map((row) => regimeGroupForFeatures(row, featureNames));
  const model = trainSoftmax(training.x, training.y, TRAINING_EPOCHS, TRAINING_LEARNING_RATE,
    featureSchemaForTimeframe(timeframe), trainingRegimeGroups);
  const trainPredictions = training.x.map((features) => predictSoftmax(model, features).indexOf(Math.max(...predictSoftmax(model, features))));
  const trainMetrics = predictionMetrics(trainPredictions, training.y);
  const validationProbabilities = validation.x.map((features) => predictSoftmax(model, features));
  const validationLabels = labelsFor(validationRows);
  const probabilityCalibration = fitTemperatureScaling(validationProbabilities, validationLabels, 100, 10);
  const calibratedValidationProbabilities = validationProbabilities.map((probabilities) => probabilityCalibration.calibrated
    ? applyTemperatureScaling(probabilities, probabilityCalibration.temperature) : probabilities);
  const validationDirectional = calibratedValidationProbabilities.map((probabilities) => probabilities[2]!);
  const returnCalibration = calibrateExpectedReturns(validationDirectional, validation.returns, 10);
  // The test period is untouched by training and calibration.
  const testProbabilities = test.x.map((features) => predictSoftmax(model, features));
  // Apply the validation-fitted temperature to the untouched test probabilities;
  // no test labels are used to fit or select calibration.
  const calibratedTestProbabilities = testProbabilities.map((probabilities) => probabilityCalibration.calibrated
    ? applyTemperatureScaling(probabilities, probabilityCalibration.temperature) : probabilities);
  const testPredictions = calibratedTestProbabilities.map((probabilities) => probabilities.indexOf(Math.max(...probabilities)));
  const testMetrics = predictionMetrics(testPredictions, test.y);
  const testProbabilityMetrics = probabilityMetrics(calibratedTestProbabilities, test.y);
  const testRegimeGroups = test.x.map((row) => regimeGroupForFeatures(row, featureNames));
  const regimeMetrics = groupedPredictionMetrics(testRegimeGroups, testPredictions, calibratedTestProbabilities, test.y);
  const baselinePredictions = test.x.map((features) => features[0]! > 0 ? 2 : features[0]! < 0 ? 0 : 1);
  const baselineAccuracy = baselinePredictions.filter((prediction, index) => prediction === test.y[index]).length / testPredictions.length;
  const comparison = compareMulticlassWithBaseline(testPredictions, baselinePredictions, test.y, 100, 20);
  const majorityClass = majorityClassPrediction(training.y);
  const majorityBaselinePredictions = test.y.map(() => majorityClass);
  const majorityBaselineComparison = compareMulticlassWithBaseline(testPredictions, majorityBaselinePredictions, test.y, 100, 20);
  const netReturnEvaluation = executionCosts
    ? evaluateDirectionalNetReturns(testPredictions, testRows.map((row) => forwardReturns[row]!), executionCosts)
    : { expectedNetReturnPct: null, samples: 0, roundTripCostRate: null };
  const costEdgeFailed = Boolean(executionCosts && (netReturnEvaluation.expectedNetReturnPct === null
    || netReturnEvaluation.expectedNetReturnPct <= 0 || netReturnEvaluation.samples < 30));
  const noEdge = !comparison.beatsBaseline || !majorityBaselineComparison.beatsBaseline || costEdgeFailed;
  const trainedAt = new Date().toISOString();
  const version = `${trainedAt.replace(/[-:.TZ]/g, '')}-${crypto.randomUUID()}`;
  const persistedTestMetrics = {
    accuracy: Number(testMetrics.accuracy.toFixed(3)),
    f1: Number(testMetrics.macroF1.toFixed(3)),
    macroF1: Number(testMetrics.macroF1.toFixed(3)),
    balancedAccuracy: Number(testMetrics.balancedAccuracy.toFixed(3)),
    brierScore: Number(testProbabilityMetrics.brierScore.toFixed(6)),
    logLoss: Number(testProbabilityMetrics.logLoss.toFixed(6)),
    confusion: testMetrics.confusion,
    perClass: testMetrics.perClass,
    classCounts: model.classCounts,
    samples: testMetrics.samples,
    validationSamples: validation.x.length,
    testStartIndex: split.testBoundary,
    predictionHorizon: PRED_HORIZON,
    baselineComparison: comparison,
    majorityBaselineComparison,
    regimeMetrics,
    expectedNetReturnPct: netReturnEvaluation.expectedNetReturnPct === null ? null : Number(netReturnEvaluation.expectedNetReturnPct.toFixed(6)),
    expectedNetReturnSamples: netReturnEvaluation.samples,
  };

  const modelState: ModelState = {
    weights: model.weights,
    bias: model.bias,
    metrics: {
      accuracy: Number(testMetrics.accuracy.toFixed(3)),
      f1: Number(testMetrics.macroF1.toFixed(3)),
      samples: testMetrics.samples,
      trainAccuracy: Number(trainMetrics.accuracy.toFixed(3)),
      trainF1: Number(trainMetrics.macroF1.toFixed(3)),
      trainSamples: trainMetrics.samples,
      momentumBaselineAccuracy: Number(baselineAccuracy.toFixed(3)),
      noEdge,
      baselineComparison: comparison,
      majorityBaselineComparison,
      brierScore: Number(testProbabilityMetrics.brierScore.toFixed(6)),
      logLoss: Number(testProbabilityMetrics.logLoss.toFixed(6)),
      regimeMetrics,
      expectedNetReturnPct: netReturnEvaluation.expectedNetReturnPct === null ? null : Number(netReturnEvaluation.expectedNetReturnPct.toFixed(6)),
      expectedNetReturnSamples: netReturnEvaluation.samples,
    },
    trainedAt,
    dataRange: { start: candles[0].time, end: candles[candles.length - 1].time },
    version,
    mean: model.mean,
    std: model.std,
    pair: symbol,
    timeframe,
    trainingDatasetId: featureDatasetId,
    returnCalibration,
    probabilityTemperature: probabilityCalibration.temperature,
    calibrated: probabilityCalibration.calibrated,
    calibrationMethod: probabilityCalibration.method,
    approvalState: 'candidate',
    featureSchemaVersion: featureSchemaForTimeframe(timeframe),
    featureNames,
    loadedAt: Date.now(),
  };
  const { error: persistError } = await supabase.from('ml_model_artifacts').insert({
    symbol,
    timeframe,
    version,
    algorithm: 'softmax-regression-v2',
    feature_schema_version: featureSchemaForTimeframe(timeframe),
    prediction_schema_version: PREDICTION_SCHEMA_VERSION,
    class_mapping: ['SELL', 'NO_TRADE', 'BUY'],
    class_counts: model.classCounts,
    model_family: 'softmax-regression-v2',
    bias_jsonb: model.bias,
    feature_names: [...featureNames],
    approval_state: noEdge ? 'no_edge' : 'candidate',
    calibrated: probabilityCalibration.calibrated,
    calibration_method: probabilityCalibration.method,
    calibration_sample_count: probabilityCalibration.samples,
    probability_temperature: probabilityCalibration.temperature,
    calibration_nll_before: probabilityCalibration.nllBefore,
    calibration_nll_after: probabilityCalibration.nllAfter,
    calibration_start: candles[validationRows[0] === undefined ? 0 : sampleIndices[validationRows[0]]]?.time ?? null,
    calibration_end: candles[sampleIndices[validationRows.at(-1) ?? 0]]?.time ?? null,
    cost_assumptions: executionCosts
      ? { spread: executionCosts.spreadRateRoundTrip, fee: executionCosts.feeRatePerSide, slippage: executionCosts.slippageRatePerSide, status: 'verified', source: 'admin-confirmed-per-symbol-server-configuration' }
      : { spread: null, fee: null, slippage: null, status: 'unavailable' },
    prediction_horizon: PRED_HORIZON,
    minimum_move_atr: labelAtrMultiple(),
    training_parameters: { epochs: TRAINING_EPOCHS, learningRate: TRAINING_LEARNING_RATE, trainFraction: 0.7, validationFraction: 0.15, testFraction: 0.15, regimeWeighting: 'inverse-frequency-per-regime-v1', costAwareHoldout: Boolean(executionCosts), ...(retrainReason ? { retrainReason } : {}) },
    dataset_id: featureDatasetId,
    provider,
    source_instrument: sourceInstrument,
    quote_currency: quoteCurrency,
    weights: model.weights,
    bias: 0,
    feature_mean: model.mean,
    feature_std: model.std,
    training_metrics: {
      accuracy: Number(trainMetrics.accuracy.toFixed(3)),
      f1: Number(trainMetrics.macroF1.toFixed(3)),
      macroF1: Number(trainMetrics.macroF1.toFixed(3)),
      balancedAccuracy: Number(trainMetrics.balancedAccuracy.toFixed(3)),
      confusion: trainMetrics.confusion,
      perClass: trainMetrics.perClass,
      samples: trainMetrics.samples,
    },
    test_metrics: persistedTestMetrics,
    momentum_baseline_accuracy: Number(baselineAccuracy.toFixed(3)),
    no_edge: noEdge,
    return_calibration: returnCalibration,
    data_start: candles[0]!.time,
    data_end: candles.at(-1)!.time,
    trained_at: trainedAt,
  });
  if (persistError) throw new Error(`Could not persist trained ML model artifact: ${persistError.message}`);
  const activeModel = modelStates.get(modelKey(symbol, timeframe)) ?? activeModelBeforeRetrain;
  const activeModelAgeMs = activeModel ? Math.max(0, Date.now() - Date.parse(activeModel.trainedAt)) : Number.POSITIVE_INFINITY;
  // Retraining creates a candidate, never an implicit deployment. Preserve a
  // fresh approved model until a separate approval action activates the candidate.
  if (activeModel && activeModel.approvalState === 'approved' && !activeModel.metrics.noEdge
    && activeModelAgeMs <= MODEL_MAX_AGE_MS) {
    modelStates.set(modelKey(symbol, timeframe), activeModel);
  } else {
    modelStates.set(modelKey(symbol, timeframe), modelState);
  }
  console.log(`[ml] retrained on ${symbol} ${timeframe}: test_acc=${testMetrics.accuracy.toFixed(3)} test_macro_f1=${testMetrics.macroF1.toFixed(3)} momentum_acc=${baselineAccuracy.toFixed(3)} baseline_discordant=${comparison.discordantPairs} baseline_lcb=${comparison.modelWinsLowerBound.toFixed(3)} no_edge=${noEdge} test_samples=${testMetrics.samples} net_return_pct=${netReturnEvaluation.expectedNetReturnPct ?? 'unavailable'} net_return_samples=${netReturnEvaluation.samples} regime_slices=${Object.keys(regimeMetrics).length}`);
  return { ok: true, metrics: modelState.metrics, version };
}

interface Candle { time: number; open: number; high: number; low: number; close: number; volume: number; }
