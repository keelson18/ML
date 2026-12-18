import { supabase } from '../lib/supabase';
import type { MLPrediction, Timeframe } from '../lib/types';
import type { BackendDecision } from '../lib/backend-api';
import { readJsonSafe } from '../../shared/http';

export interface CoachMessage { role: 'user' | 'assistant'; content: string }
export interface CoachDecisionContext { symbol: string; timeframe: Timeframe; currentDecision: BackendDecision | null }

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;

async function callEdgeFunction<T>(slug: string, body: unknown): Promise<T> {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) throw new Error('Authentication required.');
  const res = await fetch(`${SUPABASE_URL}/functions/v1/${slug}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session.access_token}`,
      apikey: import.meta.env.VITE_SUPABASE_ANON_KEY,
    },
    body: JSON.stringify(body),
  });
  const { payload } = await readJsonSafe<T>(res);
  if (!res.ok) throw new Error(`Edge function ${slug} failed (${res.status})`);
  if (payload === null) throw new Error('The Edge Function returned an empty or invalid response.');
  return payload;
}

export const mlApi = {
  async getCachedPrediction(symbol: string, timeframe: Timeframe): Promise<{ prediction: MLPrediction | null }> {
    const { data, error } = await supabase
      .from('ml_predictions')
      .select('symbol,timeframe,prediction,probability,expected_move_pct,model_version,confidence,payload')
      .eq('symbol', symbol)
      .eq('timeframe', timeframe)
      .maybeSingle();
    if (error) throw error;
    return {
      prediction: data ? {
        pair: data.symbol,
        timeframe: data.timeframe as Timeframe,
        prediction: data.prediction as MLPrediction['prediction'],
        probability: Number(data.probability),
        expected_move_pct: data.expected_move_pct === null ? null : Number(data.expected_move_pct),
        expected_move_calibrated: (data.payload as Partial<MLPrediction> | null)?.expected_move_calibrated,
        model_version: data.model_version,
        confidence: data.confidence as MLPrediction['confidence'],
        edge_status: (data.payload as Partial<MLPrediction> | null)?.edge_status,
        momentum_baseline_accuracy: (data.payload as Partial<MLPrediction> | null)?.momentum_baseline_accuracy,
        dataset_id: (data.payload as Partial<MLPrediction> | null)?.dataset_id,
        data_end: (data.payload as Partial<MLPrediction> | null)?.data_end,
        data_fetched_at: (data.payload as Partial<MLPrediction> | null)?.data_fetched_at,
        prediction_timestamp: (data.payload as Partial<MLPrediction> | null)?.prediction_timestamp,
        schema_version: (data.payload as Partial<MLPrediction> | null)?.schema_version,
        feature_schema_version: (data.payload as Partial<MLPrediction> | null)?.feature_schema_version,
        probabilities: (data.payload as Partial<MLPrediction> | null)?.probabilities,
        calibrated: (data.payload as Partial<MLPrediction> | null)?.calibrated,
        calibration_method: (data.payload as Partial<MLPrediction> | null)?.calibration_method,
        expected_gross_return_pct: (data.payload as Partial<MLPrediction> | null)?.expected_gross_return_pct,
        estimated_cost_pct: (data.payload as Partial<MLPrediction> | null)?.estimated_cost_pct,
        expected_net_return_pct: (data.payload as Partial<MLPrediction> | null)?.expected_net_return_pct,
        regime: (data.payload as Partial<MLPrediction> | null)?.regime,
        higher_timeframe_alignment: (data.payload as Partial<MLPrediction> | null)?.higher_timeframe_alignment,
        abstention_reasons: (data.payload as Partial<MLPrediction> | null)?.abstention_reasons,
      } : null,
    };
  },


  async getVersions(): Promise<{ versions: Array<{ model_version: string; created_at: string }> }> {
    const { data, error } = await supabase
      .from('ml_predictions')
      .select('model_version,created_at')
      .order('created_at', { ascending: false })
      .limit(100);
    if (error) throw error;
    return { versions: data ?? [] };
  },
};

export const coachApi = {
  async ask(messages: CoachMessage[], decision: CoachDecisionContext): Promise<{ reply: string }> {
    return callEdgeFunction('kinetic-coach', { messages, decision });
  },
};
