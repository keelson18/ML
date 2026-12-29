import { describe, expect, it } from 'vitest';
import { fingerprintFeatureDataset } from './ml-feature-dataset';
import { MTF_FEATURE_SCHEMA_V1 } from './ml-mtf-features';

const candles = (count: number, step: number) => Array.from({ length: count }, (_, index) => ({
  time: 1_800_000_000 + index * step,
  open: 100 + index / 10,
  high: 101 + index / 10,
  low: 99 + index / 10,
  close: 100 + index / 10,
  volume: 10 + index,
}));

describe('fingerprintFeatureDataset', () => {
  it('changes when any higher-timeframe candle changes', async () => {
    const base = candles(240, 900);
    const hourly = candles(80, 3600);
    const fourHourly = candles(80, 14400);
    const first = await fingerprintFeatureDataset('BTCUSD', '15m', base, [
      { timeframe: '1h', candles: hourly },
      { timeframe: '4h', candles: fourHourly },
    ], MTF_FEATURE_SCHEMA_V1);
    const revised = fourHourly.map((candle, index) => index === 79
      ? { ...candle, close: candle.close + 0.01, high: candle.high + 0.01 }
      : candle);
    const second = await fingerprintFeatureDataset('BTCUSD', '15m', base, [
      { timeframe: '1h', candles: hourly },
      { timeframe: '4h', candles: revised },
    ], MTF_FEATURE_SCHEMA_V1);
    expect(second).not.toBe(first);
  });

  it('is independent of higher-series input ordering', async () => {
    const base = candles(240, 900);
    const hourly = candles(80, 3600);
    const fourHourly = candles(80, 14400);
    const first = await fingerprintFeatureDataset('BTCUSD', '15m', base, [
      { timeframe: '1h', candles: hourly }, { timeframe: '4h', candles: fourHourly },
    ], MTF_FEATURE_SCHEMA_V1);
    const second = await fingerprintFeatureDataset('BTCUSD', '15m', base, [
      { timeframe: '4h', candles: fourHourly }, { timeframe: '1h', candles: hourly },
    ], MTF_FEATURE_SCHEMA_V1);
    expect(second).toBe(first);
  });

  it('rejects incomplete MTF series instead of creating a misleading fingerprint', async () => {
    await expect(fingerprintFeatureDataset('BTCUSD', '15m', candles(240, 900), [
      { timeframe: '1h', candles: candles(80, 3600) },
    ], MTF_FEATURE_SCHEMA_V1)).rejects.toThrow(/Every required higher-timeframe series/);
  });

  it('changes when the feature schema changes', async () => {
    const base = candles(240, 900);
    const first = await fingerprintFeatureDataset('BTCUSD', '15m', base, [], 'ohlcv-indicators-14-v1');
    const second = await fingerprintFeatureDataset('BTCUSD', '15m', base, [
      { timeframe: '1h', candles: candles(80, 3600) },
      { timeframe: '4h', candles: candles(80, 14400) },
    ], MTF_FEATURE_SCHEMA_V1);
    expect(second).not.toBe(first);
  });
});
