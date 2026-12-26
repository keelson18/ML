-- Persist explicit probability-calibration evidence without weakening existing artifact immutability.
ALTER TABLE public.ml_model_artifacts
  ADD COLUMN IF NOT EXISTS probability_temperature double precision NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS calibration_nll_before double precision,
  ADD COLUMN IF NOT EXISTS calibration_nll_after double precision;

ALTER TABLE public.ml_model_artifacts
  ADD CONSTRAINT ml_model_artifacts_probability_temperature_check
    CHECK (probability_temperature > 0 AND probability_temperature < 'Infinity'::double precision),
  ADD CONSTRAINT ml_model_artifacts_calibration_nll_check
    CHECK (
      (calibration_nll_before IS NULL OR (calibration_nll_before >= 0 AND calibration_nll_before < 'Infinity'::double precision))
      AND (calibration_nll_after IS NULL OR (calibration_nll_after >= 0 AND calibration_nll_after < 'Infinity'::double precision))
    );

CREATE INDEX IF NOT EXISTS ml_model_artifacts_approved_v2_lookup
  ON public.ml_model_artifacts (symbol, timeframe, trained_at DESC)
  WHERE prediction_schema_version = 'prediction-v2' AND approval_state = 'approved' AND no_edge = false AND calibrated = true;
