-- Additive v2 metadata. Existing v3 binary artifacts remain immutable and readable
-- for diagnostics, but the v2 inference path requires an explicit v2 contract.
ALTER TABLE public.ml_model_artifacts
  ADD COLUMN IF NOT EXISTS prediction_schema_version text,
  ADD COLUMN IF NOT EXISTS class_mapping jsonb,
  ADD COLUMN IF NOT EXISTS class_counts jsonb,
  ADD COLUMN IF NOT EXISTS model_family text;
ALTER TABLE public.ml_model_artifacts
  ADD COLUMN IF NOT EXISTS bias_jsonb jsonb,
  ADD COLUMN IF NOT EXISTS feature_names jsonb,
  ADD COLUMN IF NOT EXISTS approval_state text,
  ADD COLUMN IF NOT EXISTS calibrated boolean,
  ADD COLUMN IF NOT EXISTS calibration_method text,
  ADD COLUMN IF NOT EXISTS calibration_sample_count integer,
  ADD COLUMN IF NOT EXISTS calibration_start bigint,
  ADD COLUMN IF NOT EXISTS calibration_end bigint,
  ADD COLUMN IF NOT EXISTS cost_assumptions jsonb,
  ADD COLUMN IF NOT EXISTS promoted_at timestamptz,
  ADD COLUMN IF NOT EXISTS parent_model_version text;

ALTER TABLE public.ml_model_artifacts
  ADD CONSTRAINT ml_model_artifacts_prediction_schema_check
    CHECK (prediction_schema_version IS NULL OR prediction_schema_version = 'prediction-v2'),
  ADD CONSTRAINT ml_model_artifacts_class_mapping_check
    CHECK (class_mapping IS NULL OR class_mapping = '["SELL","NO_TRADE","BUY"]'::jsonb),
  ADD CONSTRAINT ml_model_artifacts_class_counts_check
    CHECK (class_counts IS NULL OR (jsonb_typeof(class_counts) = 'array' AND jsonb_array_length(class_counts) = 3)),
  ADD CONSTRAINT ml_model_artifacts_model_family_check
    CHECK (model_family IS NULL OR model_family = 'softmax-regression-v2');

CREATE INDEX IF NOT EXISTS ml_model_artifacts_v2_lookup
  ON public.ml_model_artifacts (symbol, timeframe, trained_at DESC)
  WHERE prediction_schema_version = 'prediction-v2';

ALTER TABLE public.ml_model_artifacts
  ADD CONSTRAINT ml_model_artifacts_bias_jsonb_check
    CHECK (bias_jsonb IS NULL OR (jsonb_typeof(bias_jsonb) = 'array' AND jsonb_array_length(bias_jsonb) = 3)),
  ADD CONSTRAINT ml_model_artifacts_feature_names_check
    CHECK (feature_names IS NULL OR jsonb_typeof(feature_names) = 'array'),
  ADD CONSTRAINT ml_model_artifacts_approval_state_check
    CHECK (approval_state IS NULL OR approval_state IN ('candidate', 'approved', 'rejected', 'no_edge')),
  ADD CONSTRAINT ml_model_artifacts_calibration_sample_check
    CHECK (calibration_sample_count IS NULL OR calibration_sample_count >= 0),
  ADD CONSTRAINT ml_model_artifacts_calibration_range_check
    CHECK (calibration_end IS NULL OR calibration_start IS NULL OR calibration_end >= calibration_start);
