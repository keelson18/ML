import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '../config';
import { fingerprintCandleDataset } from '../../../shared/candle-dataset';
import { MTF_FEATURE_SCHEMA_V1 } from '../../../shared/ml-mtf-features';
import { fetchExistingMLPrediction, fetchMLPrediction } from './mlPredictionService';

const original = {
  supabaseUrl: config.supabaseUrl,
  supabaseAnonKey: config.supabaseAnonKey,
  mlServiceApiKey: config.mlServiceApiKey,
};

const candles = Array.from({ length: 240 }, (_, index) => ({ time: 1_800_000_000 + index * 3600, open: 100, high: 101, low: 99, close: 100, volume: 10 }));

async function prediction(pair: string, timeframe: string) {
  return {
    pair, timeframe,
    schema_version: 'prediction-v2',
    feature_schema_version: 'ohlcv-indicators-14-v1',
    prediction: 'SELL',
    probabilities: { buy: 0.1, sell: 0.7, no_trade: 0.2 },
    probability: 0.7, directional_probability: 0.7,
    calibrated: false, calibration_method: null,
    higher_timeframe_alignment: 'unavailable',
    abstention_reasons: ['probability-calibration-unavailable'],
    expected_gross_return_pct: null,
    estimated_cost_pct: null,
    expected_net_return_pct: null,
    regime: null,
    expected_move_pct: -0.8, expected_move_calibrated: true,
    model_version: 'model-v1', training_dataset_id: 'train-dataset-v1',
    feature_snapshot: { return1: -0.01, rsi14: 0.3 },
    confidence: 'low', edge_status: 'candidate',
    dataset_id: await fingerprintCandleDataset(pair, timeframe, candles), data_end: candles.at(-1)!.time, data_fetched_at: Date.now(),
    prediction_timestamp: new Date().toISOString(),
  };
}

describe('ML prediction service', () => {
  beforeEach(() => {
    config.supabaseUrl = 'https://example.supabase.co';
    config.supabaseAnonKey = 'test-anon-key';
    config.mlServiceApiKey = 'm'.repeat(40);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    config.supabaseUrl = original.supabaseUrl;
    config.supabaseAnonKey = original.supabaseAnonKey;
    config.mlServiceApiKey = original.mlServiceApiKey;
  });

  it('requests authenticated predictions with first-use training enabled and validates model lineage', async () => {
    const fetchMock = vi.fn().mockImplementation(async (_url: string, init: RequestInit) => {
      const expectedCandles = JSON.parse(String(init.body)).expectedCandles;
      return new Response(JSON.stringify({ ...(await prediction('BTCUSD', '1h')), dataset_id: await fingerprintCandleDataset('BTCUSD', '1h', expectedCandles) }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const result = await fetchMLPrediction('BTCUSD', '1h', 'user-access-token', candles);
    expect(result).toMatchObject({ pair: 'BTCUSD', prediction: 'SELL', directional_probability: 0.7 });
    const request = fetchMock.mock.calls[0]![1] as RequestInit;
    expect(request.headers).toMatchObject({ Authorization: 'Bearer user-access-token', apikey: 'test-anon-key' });
    expect(JSON.parse(String(request.body))).toMatchObject({ pair: 'BTCUSD', timeframe: '1h', trainIfMissing: true, expectedCandles: candles });
  });

  it('does not call inference when the chart series is shorter than the model lookback', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(fetchMLPrediction('BTCUSD', '1h', 'user-access-token', candles.slice(0, 209)))
      .rejects.toMatchObject({ status: 422 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a prediction whose exact candle-series fingerprint differs', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => new Response(JSON.stringify({ ...(await prediction('BTCUSD', '1h')), dataset_id: 'sha256:wrong' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(fetchMLPrediction('BTCUSD', '1h', 'user-access-token', candles))
      .rejects.toMatchObject({ status: 409 });
  });

  it('rejects mismatched prediction symbols instead of passing them into the decision engine', async () => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response(JSON.stringify(await prediction('ETHUSD', '1h')), { status: 200 })));
    await expect(fetchMLPrediction('BTCUSD', '1h', 'user-access-token', candles))
      .rejects.toMatchObject({ status: 502 });
  });

  it('uses service authentication for read-only inference and caches missing models', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: 'No trained model is available.' }), { status: 404 }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await fetchExistingMLPrediction('UNTRAINEDX', '4h')).toBeUndefined();
    expect(await fetchExistingMLPrediction('UNTRAINEDX', '4h')).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const request = fetchMock.mock.calls[0]![1] as RequestInit;
    expect(request.headers).toMatchObject({ 'x-api-key': 'm'.repeat(40), apikey: 'test-anon-key', Authorization: 'Bearer test-anon-key' });
    expect(JSON.parse(String(request.body))).toMatchObject({ pair: 'UNTRAINEDX', timeframe: '4h', trainIfMissing: false });
  });

  it('rechecks exact MTF inputs instead of reusing a base-only cached prediction', async () => {
    const fetchMock = vi.fn().mockImplementation(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      return new Response(JSON.stringify({
        ...(await prediction('BTCUSD', '1h')),
        dataset_id: await fingerprintCandleDataset('BTCUSD', '1h', body.expectedCandles),
      }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const first = await fetchExistingMLPrediction('BTCUSD', '1h', candles);
    const second = await fetchExistingMLPrediction('BTCUSD', '1h', candles);
    expect(first?.dataset_id).toBe(await fingerprintCandleDataset('BTCUSD', '1h', candles));
    expect(second?.dataset_id).toBe(first?.dataset_id);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]!.body))).toMatchObject({
      pair: 'BTCUSD', timeframe: '1h', trainIfMissing: false, expectedCandles: candles,
    });

    const nextCandles = candles.map((candle, index) => index === candles.length - 1
      ? { ...candle, close: candle.close + 0.25, high: candle.high + 0.25 }
      : candle);
    const next = await fetchExistingMLPrediction('BTCUSD', '1h', nextCandles);
    expect(next?.dataset_id).toBe(await fingerprintCandleDataset('BTCUSD', '1h', nextCandles));
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('requires a server-side key for autonomous service inference', async () => {
    config.mlServiceApiKey = '';
    await expect(fetchExistingMLPrediction('BTCUSD', '1h')).resolves.toBeUndefined();
  });

  it('accepts MTF predictions only when the complete feature dataset has an identity', async () => {
    const fetchMock = vi.fn().mockImplementation(async (_url: string, init: RequestInit) => {
      const expectedCandles = JSON.parse(String(init.body)).expectedCandles;
      return new Response(JSON.stringify({
        ...(await prediction('BTCUSD', '1h')),
        feature_schema_version: MTF_FEATURE_SCHEMA_V1,
        feature_dataset_id: 'sha256:mtf-feature-dataset',
        dataset_id: await fingerprintCandleDataset('BTCUSD', '1h', expectedCandles),
      }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const result = await fetchMLPrediction('BTCUSD', '1h', 'user-access-token', candles);
    expect(result.feature_schema_version).toBe(MTF_FEATURE_SCHEMA_V1);
    expect(result.feature_dataset_id).toBe('sha256:mtf-feature-dataset');
  });

  it('rejects legacy binary prediction payloads', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      pair: 'BTCUSD', timeframe: '1h', prediction: 'up', probability: 0.7,
      model_version: 'legacy-v1', training_dataset_id: 'legacy-training',
      feature_snapshot: { return1: 0.01 }, confidence: 'high',
      edge_status: 'beats-momentum-baseline', dataset_id: 'legacy-dataset',
      data_fetched_at: Date.now(), prediction_timestamp: new Date().toISOString(),
    }), { status: 200 })));
    await expect(fetchMLPrediction('BTCUSD', '1h', 'user-access-token'))
      .rejects.toMatchObject({ status: 502 });
  });
});
