import { describe, expect, it } from 'vitest';
import { mlIntelligenceEngine } from './ml-engine';
import { fingerprintCandleDataset } from '../../../shared/candle-dataset';

const baseContext = {
  inputContextId: 'ctx-1',
  symbol: 'BTCUSD',
  timeframe: '1h' as const,
  candles: Array.from({ length: 60 }, (_, index) => ({ time: 1_800_000_000 + index * 3600, open: 100, high: 101, low: 99, close: 100, volume: 10 })),
  datasetId: 'pending-fingerprint',
  featureSnapshot: { candleCount: 100 },
};

async function prediction(overrides: Record<string, unknown> = {}) {
  return {
    pair: 'BTCUSD',
    timeframe: '1h' as const,
    schema_version: 'prediction-v2' as const,
    feature_schema_version: 'ohlcv-indicators-14-v1' as const,
    prediction: 'BUY' as const,
    probabilities: { buy: 0.7, sell: 0.1, no_trade: 0.2 },
    calibrated: true,
    calibration_method: 'validation-buckets-v1',
    higher_timeframe_alignment: 'aligned' as const,
    abstention_reasons: [],
    probability: 0.7,
    expected_move_pct: 1,
    model_version: 'model-1',
    training_dataset_id: 'training-dataset-1',
    confidence: 'high' as const,
    edge_status: 'approved' as const,
    dataset_id: await fingerprintCandleDataset('BTCUSD', '1h', baseContext.candles),
    data_end: baseContext.candles.at(-1)!.time,
    data_fetched_at: Date.now(),
    prediction_timestamp: new Date().toISOString(),
    ...overrides,
  };
}

describe('ML intelligence engine', () => {
  it('accepts only fresh, lineage-matched predictions with a validated edge', async () => {
    const datasetId = await fingerprintCandleDataset('BTCUSD', '1h', baseContext.candles);
    const result = mlIntelligenceEngine.analyze({ ...baseContext, datasetId, prediction: await prediction() });

    expect(result.status).toBe('ok');
    expect(result.result.usable).toBe(true);
    expect(result.confidence).toBe(0.7);
  });

  it('accepts calibrated MTF predictions when both base and feature-dataset lineage are present', async () => {
    const datasetId = await fingerprintCandleDataset('BTCUSD', '1h', baseContext.candles);
    const result = mlIntelligenceEngine.analyze({
      ...baseContext,
      datasetId,
      prediction: await prediction({
        feature_schema_version: 'ohlcv-mtf-compact-v1',
        feature_dataset_id: 'higher-timeframe-feature-fingerprint',
      }),
    });

    expect(result.status).toBe('ok');
    expect(result.result.usable).toBe(true);
    expect(result.result.lineageComplete).toBe(true);
  });

  it('rejects MTF predictions without their higher-timeframe feature fingerprint', async () => {
    const datasetId = await fingerprintCandleDataset('BTCUSD', '1h', baseContext.candles);
    const result = mlIntelligenceEngine.analyze({
      ...baseContext,
      datasetId,
      prediction: await prediction({ feature_schema_version: 'ohlcv-mtf-compact-v1' }),
    });

    expect(result.status).toBe('degraded');
    expect(result.result.usable).toBe(false);
    expect(result.result.lineageComplete).toBe(false);
  });

  it('uses directional confidence for bearish predictions rather than raw P(up)', async () => {
    const result = mlIntelligenceEngine.analyze({
      ...baseContext,
      datasetId: await fingerprintCandleDataset('BTCUSD', '1h', baseContext.candles),
      prediction: await prediction({ prediction: 'SELL', probability: 0.7, probabilities: { buy: 0.1, sell: 0.7, no_trade: 0.2 }, directional_probability: 0.7 }),
    });
    expect(result.result.usable).toBe(true);
    expect(result.confidence).toBe(0.7);
    expect(result.evidence[0]?.direction).toBe('bearish');
    expect(result.evidence[0]?.score).toBe(0.7);
  });

  it('rejects stale and future-dated prediction timestamps even when candle data is recent', async () => {
    const datasetId = await fingerprintCandleDataset('BTCUSD', '1h', baseContext.candles);
    const stale = mlIntelligenceEngine.analyze({
      ...baseContext, datasetId,
      prediction: await prediction({ prediction_timestamp: new Date(Date.now() - 6 * 60 * 1000).toISOString() }),
    });
    const future = mlIntelligenceEngine.analyze({
      ...baseContext, datasetId,
      prediction: await prediction({ prediction_timestamp: new Date(Date.now() + 60_000).toISOString() }),
    });
    expect(stale.result.usable).toBe(false);
    expect(future.result.usable).toBe(false);
    expect(stale.warnings.join(' ')).toContain('future-dated');
    expect(future.warnings.join(' ')).toContain('future-dated');
  });

  it('downgrades mismatched lineage and no-edge predictions', async () => {
    const mismatched = mlIntelligenceEngine.analyze({
      ...baseContext,
      prediction: await prediction({ dataset_id: 'other-dataset', edge_status: 'no-edge' }),
    });

    expect(mismatched.status).toBe('degraded');
    expect(mismatched.result.usable).toBe(false);
    expect(mismatched.confidence).toBe(0);
    expect(mismatched.warnings.length).toBeGreaterThan(0);
  });
});
