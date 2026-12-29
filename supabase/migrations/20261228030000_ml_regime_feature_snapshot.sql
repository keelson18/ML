-- Expand snapshot capacity for 18 base features plus up to two 12-feature HTF blocks.
ALTER TABLE public.ml_prediction_observations
  DROP CONSTRAINT IF EXISTS ml_prediction_observations_feature_snapshot_check;

ALTER TABLE public.ml_prediction_observations
  ADD CONSTRAINT ml_prediction_observations_feature_snapshot_check
  CHECK (
    jsonb_typeof(feature_snapshot) = 'object'
    AND jsonb_object_length(feature_snapshot) BETWEEN 18 AND 50
    AND feature_snapshot ?& ARRAY[
      'return1', 'return3', 'return5', 'return10', 'return20', 'rsi14',
      'macd', 'macdSignal', 'sma20Distance', 'sma50Distance', 'sma200Distance',
      'bollingerWidth', 'volumeChange', 'atr14Pct', 'regimeTrendDirection',
      'regimeTrendStrength', 'regimeVolatilityRatio', 'regimeRangePosition'
    ]
    AND public.ml_jsonb_object_values_are_numbers(feature_snapshot)
  );
