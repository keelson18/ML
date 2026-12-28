import { fingerprintCandleDataset, type CandleFingerprintInput } from './candle-dataset';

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
  const baseId = await fingerprintCandleDataset(symbol, baseTimeframe, baseCandles);
  const sorted = [...higherSeries].sort((a, b) => a.timeframe.localeCompare(b.timeframe));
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
