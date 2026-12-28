-- Enable reproducible multi-timeframe model inputs without rewriting historical observations.
-- Existing rows are backfilled to their original base-series identity.
ALTER TABLE public.ml_prediction_observations
  ADD COLUMN IF NOT EXISTS feature_dataset_id text;

UPDATE public.ml_prediction_observations
SET feature_dataset_id = dataset_id
WHERE feature_dataset_id IS NULL;

ALTER TABLE public.ml_prediction_observations
  ALTER COLUMN feature_dataset_id SET NOT NULL;

ALTER TABLE public.ml_prediction_observations
  DROP CONSTRAINT IF EXISTS ml_prediction_observations_feature_snapshot_check,
  DROP CONSTRAINT IF EXISTS ml_prediction_observations_feature_schema_version_check,
  DROP CONSTRAINT IF EXISTS ml_prediction_observations_symbol_timeframe_data_end_model_version_dataset_id_key;

ALTER TABLE public.ml_prediction_observations
  ADD CONSTRAINT ml_prediction_observations_feature_snapshot_check
    CHECK (
      jsonb_typeof(feature_snapshot) = 'object'
      AND jsonb_object_length(feature_snapshot) BETWEEN 14 AND 30
    ),
  ADD CONSTRAINT ml_prediction_observations_feature_schema_version_check
    CHECK (feature_schema_version IN ('ohlcv-indicators-14-v1', 'ohlcv-mtf-compact-v1')),
  ADD CONSTRAINT ml_prediction_observations_feature_dataset_id_check
    CHECK (length(feature_dataset_id) BETWEEN 1 AND 200);

-- Distinct HTF history must be allowed to create a new observation even when
-- the base chart candles are unchanged (e.g. provider history corrections).
CREATE UNIQUE INDEX IF NOT EXISTS ml_prediction_observations_feature_dataset_unique
  ON public.ml_prediction_observations (symbol, timeframe, data_end, model_version, feature_dataset_id);
