import type { MLPrediction, Timeframe } from '../../../src/lib/types';
import { readJsonSafe } from '../../../shared/http';
import { config } from '../config.js';

export class MLPredictionServiceError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export async function fetchMLPrediction(pair: string, timeframe: Timeframe, accessToken: string): Promise<MLPrediction> {
  if (!config.supabaseUrl || !config.supabaseAnonKey) throw new MLPredictionServiceError('ML prediction service is not configured.', 503);
  let response: Response;
  try {
    response = await fetch(`${config.supabaseUrl.replace(/\/$/, '')}/functions/v1/ml-predict/predict`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}`, apikey: config.supabaseAnonKey },
      body: JSON.stringify({ pair, timeframe }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new MLPredictionServiceError('ML prediction service is unreachable.', 502);
  }
  const { payload } = await readJsonSafe<MLPrediction & { error?: string }>(response);
  if (!response.ok) throw new MLPredictionServiceError(payload?.error ?? `ML prediction failed (${response.status}).`, response.status);
  if (payload === null) throw new MLPredictionServiceError('ML prediction service returned an invalid response.', 502);
  return payload;
}
