import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '../config';
import { fetchExistingMLPrediction, fetchMLPrediction } from './mlPredictionService';

const original = {
  supabaseUrl: config.supabaseUrl,
  supabaseAnonKey: config.supabaseAnonKey,
  mlServiceApiKey: config.mlServiceApiKey,
};

function prediction(pair: string, timeframe: string) {
  return {
    pair, timeframe, prediction: 'down', probability: 0.3, directional_probability: 0.7,
    expected_move_pct: -0.8, expected_move_calibrated: true,
    model_version: 'model-v1', training_dataset_id: 'train-dataset-v1',
    feature_snapshot: { return1: -0.01, rsi14: 0.3 },
    confidence: 'high', edge_status: 'beats-momentum-baseline',
    dataset_id: 'live-dataset-v1', data_fetched_at: Date.now(),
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
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(prediction('BTCUSD', '1h')), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const result = await fetchMLPrediction('BTCUSD', '1h', 'user-access-token');
    expect(result).toMatchObject({ pair: 'BTCUSD', prediction: 'down', directional_probability: 0.7 });
    const request = fetchMock.mock.calls[0]![1] as RequestInit;
    expect(request.headers).toMatchObject({ Authorization: 'Bearer user-access-token', apikey: 'test-anon-key' });
    expect(JSON.parse(String(request.body))).toMatchObject({ pair: 'BTCUSD', timeframe: '1h', trainIfMissing: true });
  });

  it('rejects mismatched prediction symbols instead of passing them into the decision engine', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(prediction('ETHUSD', '1h')), { status: 200 })));
    await expect(fetchMLPrediction('BTCUSD', '1h', 'user-access-token'))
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

  it('requires a server-side key for autonomous service inference', async () => {
    config.mlServiceApiKey = '';
    await expect(fetchExistingMLPrediction('BTCUSD', '1h')).resolves.toBeUndefined();
  });
});
