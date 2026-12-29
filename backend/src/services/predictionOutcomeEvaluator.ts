import type { Candle, Timeframe } from '../../../src/lib/types';
import { getSupabaseClient } from '../db';
import { classifyMlOutcome, classifyMlPredictionError, locateOutcomeOrigin, multiclassBrierScore } from '../../../shared/ml-outcomes';

interface PendingPrediction {
  id: string;
  data_end: number;
  provider: string;
  prediction_horizon_bars: number;
  reference_price: number;
  neutral_threshold_pct: number;
  predicted_class: 'BUY' | 'SELL' | 'NO_TRADE';
  probabilities: { buy: number; sell: number; no_trade: number };
}

/**
 * Evaluates immutable predictions against the Nth subsequent observed candle.
 * Counting actual candles (rather than elapsed clock intervals) handles weekends,
 * exchange sessions and provider gaps consistently with the training label builder.
 */
export async function evaluatePredictionOutcomes(input: {
  symbol: string;
  timeframe: Timeframe;
  candles: readonly Candle[];
  provider: string;
  datasetId: string;
}): Promise<{ evaluated: number; missedData: number }> {
  const orderedCandles = [...input.candles].sort((a, b) => a.time - b.time);
  if (orderedCandles.length === 0) return { evaluated: 0, missedData: 0 };
  const candleTimes = orderedCandles.map((candle) => candle.time);
  if (orderedCandles.some((candle, index) => !Number.isSafeInteger(candle.time)
    || !Number.isFinite(candle.close) || candle.close <= 0
    || (index > 0 && candle.time <= orderedCandles[index - 1]!.time))) {
    throw new Error('Outcome candles must have unique increasing timestamps and finite positive closes.');
  }
  const client = getSupabaseClient();
  const { data: pending, error: pendingError } = await client.from('ml_prediction_observations')
    .select('id,data_end,provider,prediction_horizon_bars,reference_price,neutral_threshold_pct,predicted_class,probabilities')
    .eq('symbol', input.symbol)
    .eq('timeframe', input.timeframe)
    .eq('provider', input.provider)
    .eq('status', 'pending')
    // Exclude old/new observations outside this fetch window so they cannot
    // occupy the 1,000-row cap and starve predictions that have matured.
    .gte('data_end', candleTimes[0]!)
    .lte('data_end', candleTimes[candleTimes.length - 1]!)
    .order('data_end', { ascending: true })
    .limit(1000);
  if (pendingError) throw new Error('Pending ML predictions could not be loaded for outcome evaluation.');

  let evaluated = 0;
  let missedData = 0;
  for (const raw of pending ?? []) {
    const prediction = raw as unknown as PendingPrediction;
    const dataEnd = Number(prediction.data_end);
    const horizon = Number(prediction.prediction_horizon_bars);
    const referencePrice = Number(prediction.reference_price);
    const thresholdPct = Number(prediction.neutral_threshold_pct);
    if (!prediction.id || !Number.isSafeInteger(dataEnd) || dataEnd <= 0
      || !Number.isInteger(horizon) || horizon < 1
      || !Number.isFinite(referencePrice) || referencePrice <= 0
      || !Number.isFinite(thresholdPct) || thresholdPct < 0) {
      throw new Error('A stored ML prediction has invalid outcome lineage.');
    }

    // Never compare a prediction with another provider's price history.
    if (prediction.provider !== input.provider) continue;

    const origin = locateOutcomeOrigin(candleTimes, dataEnd);
    // A bounded/rolling candle fetch cannot prove that older (or newer) history is missing.
    // Leave those observations pending until their source window can be fetched.
    if (origin.status === 'outside_window') continue;
    if (origin.status === 'missing_within_window') {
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

    const targetCandle = orderedCandles[origin.index + horizon];
    if (!targetCandle) continue; // Forward horizon has not matured yet.
    const actualReturnPct = ((targetCandle.close / referencePrice) - 1) * 100;
    const actualClass = classifyMlOutcome(actualReturnPct, thresholdPct);
    const brierScore = multiclassBrierScore(prediction.probabilities, actualClass);
    const { error: outcomeError } = await client.from('ml_prediction_outcomes').upsert({
      prediction_id: prediction.id,
      evaluation_status: 'evaluated',
      outcome_candle_time: new Date(targetCandle.time * 1000).toISOString(),
      outcome_dataset_id: input.datasetId,
      outcome_provider: input.provider,
      actual_return_pct: actualReturnPct,
      actual_class: actualClass,
      class_correct: prediction.predicted_class === actualClass,
      error_category: classifyMlPredictionError(prediction.predicted_class, actualClass),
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
