import { fingerprintCandleDataset, type CandleFingerprintInput } from './candle-dataset.ts';
import { requiredMtfTimeframes, MTF_FEATURE_SCHEMA_V1 } from './ml-mtf-features.ts';
import { FEATURE_SCHEMA_OHLCV_V1 } from './ml-multiclass.ts';

export interface FeatureDatasetSeries {
  timeframe: string;
  candles: readonly CandleFingerprintInput[];
}

/**
 * Identity of every candle series used to construct one model feature vector.
 * This prevents a model trained against one HTF history from being reused
 * against another history that happens to share the same base timeframe.
 */
export async function fingerprintFeatureDataset(
  symbol: string,
  baseTimeframe: string,
  baseCandles: readonly CandleFingerprintInput[],
  higherSeries: readonly FeatureDatasetSeries[],
  featureSchemaVersion: string,
): Promise<string> {
  if (!featureSchemaVersion || featureSchemaVersion.length > 100) {
    throw new Error('A valid feature schema version is required.');
  }
  const required = requiredMtfTimeframes(baseTimeframe);
  const sorted = [...higherSeries].sort((a, b) => a.timeframe.localeCompare(b.timeframe));
  const suppliedTimeframes = sorted.map((series) => series.timeframe);
  if (featureSchemaVersion === MTF_FEATURE_SCHEMA_V1) {
    if (!required.length || JSON.stringify(suppliedTimeframes) !== JSON.stringify([...required].sort())) {
      throw new Error('Every required higher-timeframe series must be fingerprinted for the MTF schema.');
    }
  } else if (featureSchemaVersion !== FEATURE_SCHEMA_OHLCV_V1 || suppliedTimeframes.length > 0) {
    throw new Error('Feature dataset series do not match the declared feature schema.');
  }
  const baseId = await fingerprintCandleDataset(symbol, baseTimeframe, baseCandles);
  const identities: Array<[string, string]> = [];
  for (const series of sorted) {
    if (series.timeframe === baseTimeframe) throw new Error('Higher timeframe cannot equal the base timeframe.');
    identities.push([series.timeframe, await fingerprintCandleDataset(symbol, series.timeframe, series.candles)]);
  }
  const canonical = JSON.stringify(['quantum-feature-dataset-v1', symbol, baseTimeframe, featureSchemaVersion, baseId, identities]);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `sha256:${hex}`;
}
