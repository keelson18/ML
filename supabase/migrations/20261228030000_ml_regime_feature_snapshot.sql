-- Preserve legacy 14-feature observations while requiring the regime fields
-- for regime-aware schemas. Two HTF blocks add 24 keys to the 18 base fields.
ALTER TABLE public.ml_prediction_observations
  DROP CONSTRAINT IF EXISTS ml_prediction_observations_feature_snapshot_check;

ALTER TABLE public.ml_prediction_observations
  ADD CONSTRAINT ml_prediction_observations_feature_snapshot_check
  CHECK (
    jsonb_typeof(feature_snapshot) = 'object'
    AND public.ml_jsonb_object_key_count(feature_snapshot) BETWEEN 14 AND 50
    AND feature_snapshot ?& ARRAY[
      'return1', 'return3', 'return5', 'return10', 'return20', 'rsi14',
      'macd', 'macdSignal', 'sma20Distance', 'sma50Distance', 'sma200Distance',
      'bollingerWidth', 'volumeChange', 'atr14Pct'
    ]
    AND (
      feature_schema_version NOT IN ('ohlcv-regime-18-v2', 'ohlcv-regime-mtf-compact-v2')
      OR (
        public.ml_jsonb_object_key_count(feature_snapshot) >= 18
        AND feature_snapshot ?& ARRAY[
          'regimeTrendDirection', 'regimeTrendStrength',
          'regimeVolatilityRatio', 'regimeRangePosition'
        ]
      )
    )
    AND public.ml_jsonb_object_values_are_numbers(feature_snapshot)
  );
