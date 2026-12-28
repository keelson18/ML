-- Accept the regime-aware feature contracts while retaining legacy artifacts for audit.
ALTER TABLE public.ml_prediction_observations
  DROP CONSTRAINT IF EXISTS ml_prediction_observations_feature_schema_version_check;

ALTER TABLE public.ml_prediction_observations
  ADD CONSTRAINT ml_prediction_observations_feature_schema_version_check
  CHECK (feature_schema_version IN (
    'ohlcv-indicators-14-v1',
    'ohlcv-mtf-compact-v1',
    'ohlcv-regime-18-v2',
    'ohlcv-regime-mtf-compact-v2'
  ));
