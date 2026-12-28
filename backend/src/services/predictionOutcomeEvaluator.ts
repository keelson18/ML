import type { Candle, Timeframe } from '../../../src/lib/types';
import { candleIndex } from '../../../src/lib/candle-clock';
import { getSupabaseClient } from '../db';
import { classifyMlOutcome, multiclassBrierScore, type MlOutcomeClass } from '../../../shared/ml-outcomes';

interface PendingPrediction {
  id: string;
  target_candle_index: number;
  reference_price: number;
  neutral_threshold_pct: number;
  probabilities: { buy: number; sell: number; no_trade: number };
}

/**
 * Evaluates immutable model predictions only when their full forward horizon is available.
 * A missed target candle is recorded as missing data, never silently relabelled using a later bar.
 */
export async function evaluatePredictionOutcomes(input: {
  symbol: string;
  timeframe: Timeframe;
  candle: Candle;
  provider: string;
  datasetId: string;
}): Promise<{ evaluated: number; missedData: number }> {
  const client = getSupabaseClient();
  const currentIndex = candleIndex(input.timeframe, input.candle.time);
  const { data: pending, error: pendingError } = await client.from('ml_prediction_observations')
    .select('id,target_candle_index,reference_price,neutral_threshold_pct,probabilities')
    .eq('symbol', input.symbol)
    .eq('timeframe', input.timeframe)
    .eq('status', 'pending')
    .lte('target_candle_index', currentIndex)
    .order('target_candle_index', { ascending: true })
    .limit(250);
  if (pendingError) throw new Error('Pending ML predictions could not be loaded for outcome evaluation.');

  let evaluated = 0;
  let missedData = 0;
  for (const raw of pending ?? []) {
    const prediction = raw as unknown as PendingPrediction;
    const targetIndex = Number(prediction.target_candle_index);
    const referencePrice = Number(prediction.reference_price);
    const thresholdPct = Number(prediction.neutral_threshold_pct);
    if (!prediction.id || !Number.isSafeInteger(targetIndex) || !Number.isFinite(referencePrice)
      || referencePrice <= 0 || !Number.isFinite(thresholdPct) || thresholdPct < 0) {
      throw new Error('A stored ML prediction has invalid outcome lineage.');
    }

    if (targetIndex !== currentIndex) {
      const { error: outcomeError } = await client.from('ml_prediction_outcomes').upsert({
        prediction_id: prediction.id,
        evaluation_status: 'missed_data',
      }, { onConflict: 'prediction_id', ignoreDuplicates: true });
      if (outcomeError) throw new Error('Missing-data ML outcome could not be recorded.');
      const { error: updateError } = await client.from('ml_prediction_observations')
        .update({ status: 'missed_data' }).eq('id', prediction.id).eq('status', 'pending');
      if (updateError) throw new Error('ML prediction missing-data status could not be updated.');
      missedData += 1;
      continue;
    }

    const actualReturnPct = ((input.candle.close / referencePrice) - 1) * 100;
    const actualClass = classifyMlOutcome(actualReturnPct, thresholdPct);
    const probabilities = prediction.probabilities;
    const brierScore = multiclassBrierScore(probabilities, actualClass);
    const predictedClass = (() => {
      const buy = Number(probabilities.buy);
      const sell = Number(probabilities.sell);
      const noTrade = Number(probabilities.no_trade);
      if (![buy, sell, noTrade].every(Number.isFinite)) throw new Error('Stored ML prediction probabilities are invalid.');
      return buy >= sell && buy >= noTrade ? 'BUY'
        : sell >= noTrade ? 'SELL' : 'NO_TRADE';
    })();
    const { error: outcomeError } = await client.from('ml_prediction_outcomes').upsert({
      prediction_id: prediction.id,
      evaluation_status: 'evaluated',
      outcome_candle_time: new Date(input.candle.time * 1000).toISOString(),
      outcome_dataset_id: input.datasetId,
      outcome_provider: input.provider,
      actual_return_pct: actualReturnPct,
      actual_class: actualClass,
      class_correct: predictedClass === actualClass,
      brier_score: brierScore,
    }, { onConflict: 'prediction_id', ignoreDuplicates: true });
    if (outcomeError) throw new Error('ML prediction outcome could not be persisted.');
    const { error: updateError } = await client.from('ml_prediction_observations')
      .update({ status: 'evaluated' }).eq('id', prediction.id).eq('status', 'pending');
    if (updateError) throw new Error('ML prediction evaluated status could not be updated.');
    evaluated += 1;
  }
  return { evaluated, missedData };
}
