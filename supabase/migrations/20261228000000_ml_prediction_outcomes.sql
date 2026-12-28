-- Immutable, reproducible ML prediction observations and their independently evaluated outcomes.
-- Writes are service-role only; end users cannot alter training evidence.
CREATE TABLE IF NOT EXISTS public.ml_prediction_observations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  observation_key text NOT NULL UNIQUE CHECK (length(observation_key) BETWEEN 1 AND 500),
  symbol text NOT NULL CHECK (length(symbol) BETWEEN 2 AND 30),
  timeframe text NOT NULL CHECK (timeframe IN ('1m','3m','5m','15m','30m','1h','4h','1d','1w','1M')),
  prediction_timestamp timestamptz NOT NULL,
  data_end bigint NOT NULL CHECK (data_end > 0),
  prediction_horizon_bars integer NOT NULL CHECK (prediction_horizon_bars BETWEEN 1 AND 100),
  reference_price double precision NOT NULL CHECK (reference_price > 0 AND reference_price < 'Infinity'::double precision),
  neutral_threshold_pct double precision NOT NULL CHECK (neutral_threshold_pct >= 0 AND neutral_threshold_pct < 'Infinity'::double precision),
  predicted_class text NOT NULL CHECK (predicted_class IN ('BUY','SELL','NO_TRADE')),
  probabilities jsonb NOT NULL CHECK (
    jsonb_typeof(probabilities) = 'object'
    AND jsonb_typeof(probabilities->'buy') = 'number'
    AND jsonb_typeof(probabilities->'sell') = 'number'
    AND jsonb_typeof(probabilities->'no_trade') = 'number'
    AND (probabilities->>'buy')::numeric BETWEEN 0 AND 1
    AND (probabilities->>'sell')::numeric BETWEEN 0 AND 1
    AND (probabilities->>'no_trade')::numeric BETWEEN 0 AND 1
    AND abs((probabilities->>'buy')::numeric + (probabilities->>'sell')::numeric + (probabilities->>'no_trade')::numeric - 1) <= 0.01
  ),
  feature_snapshot jsonb NOT NULL CHECK (
    jsonb_typeof(feature_snapshot) = 'object'
    AND feature_snapshot ?& ARRAY['return1', 'return3', 'return5', 'return10', 'return20', 'rsi14', 'macd', 'macdSignal', 'sma20Distance', 'sma50Distance', 'sma200Distance', 'bollingerWidth', 'volumeChange', 'atr14Pct']
    AND feature_snapshot - ARRAY['return1', 'return3', 'return5', 'return10', 'return20', 'rsi14', 'macd', 'macdSignal', 'sma20Distance', 'sma50Distance', 'sma200Distance', 'bollingerWidth', 'volumeChange', 'atr14Pct'] = '{}'::jsonb
    AND jsonb_typeof(feature_snapshot->'return1') = 'number'
    AND jsonb_typeof(feature_snapshot->'return3') = 'number'
    AND jsonb_typeof(feature_snapshot->'return5') = 'number'
    AND jsonb_typeof(feature_snapshot->'return10') = 'number'
    AND jsonb_typeof(feature_snapshot->'return20') = 'number'
    AND jsonb_typeof(feature_snapshot->'rsi14') = 'number'
    AND jsonb_typeof(feature_snapshot->'macd') = 'number'
    AND jsonb_typeof(feature_snapshot->'macdSignal') = 'number'
    AND jsonb_typeof(feature_snapshot->'sma20Distance') = 'number'
    AND jsonb_typeof(feature_snapshot->'sma50Distance') = 'number'
    AND jsonb_typeof(feature_snapshot->'sma200Distance') = 'number'
    AND jsonb_typeof(feature_snapshot->'bollingerWidth') = 'number'
    AND jsonb_typeof(feature_snapshot->'volumeChange') = 'number'
    AND jsonb_typeof(feature_snapshot->'atr14Pct') = 'number'
  ),
  schema_version text NOT NULL CHECK (schema_version = 'prediction-v2'),
  feature_schema_version text NOT NULL CHECK (feature_schema_version = 'ohlcv-indicators-14-v1'),
  model_version text NOT NULL CHECK (length(model_version) BETWEEN 1 AND 200),
  training_dataset_id text NOT NULL CHECK (length(training_dataset_id) BETWEEN 1 AND 200),
  dataset_id text NOT NULL CHECK (length(dataset_id) BETWEEN 1 AND 200),
  provider text NOT NULL CHECK (length(provider) BETWEEN 1 AND 100),
  data_fetched_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','evaluated','missed_data')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (symbol, timeframe, data_end, model_version, dataset_id)
);

CREATE INDEX IF NOT EXISTS ml_prediction_observations_pending_idx
  ON public.ml_prediction_observations (symbol, timeframe, data_end)
  WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS ml_prediction_observations_model_idx
  ON public.ml_prediction_observations (model_version, prediction_timestamp DESC);

CREATE TABLE IF NOT EXISTS public.ml_prediction_outcomes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  prediction_id uuid NOT NULL UNIQUE REFERENCES public.ml_prediction_observations(id) ON DELETE RESTRICT,
  evaluation_status text NOT NULL CHECK (evaluation_status IN ('evaluated','missed_data')),
  outcome_candle_time timestamptz,
  outcome_dataset_id text,
  outcome_provider text,
  actual_return_pct double precision,
  actual_class text CHECK (actual_class IS NULL OR actual_class IN ('BUY','SELL','NO_TRADE')),
  class_correct boolean,
  error_category text CHECK (error_category IS NULL OR error_category IN ('correct_prediction','bullish_direction_error','bearish_direction_error','false_bullish_signal','false_bearish_signal','missed_bullish_move','missed_bearish_move')),
  brier_score double precision,
  evaluated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (evaluation_status = 'evaluated'
      AND outcome_candle_time IS NOT NULL
      AND outcome_dataset_id IS NOT NULL
      AND outcome_provider IS NOT NULL
      AND actual_return_pct IS NOT NULL
      AND actual_class IS NOT NULL
      AND class_correct IS NOT NULL
      AND error_category IS NOT NULL
      AND brier_score IS NOT NULL)
    OR
    (evaluation_status = 'missed_data'
      AND actual_return_pct IS NULL
      AND actual_class IS NULL
      AND class_correct IS NULL
      AND error_category IS NULL
      AND brier_score IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS ml_prediction_outcomes_status_idx
  ON public.ml_prediction_outcomes (evaluation_status, evaluated_at DESC);


-- Prediction payloads are immutable after insertion; only their terminal evaluation status may change.
CREATE OR REPLACE FUNCTION public.guard_ml_prediction_observation_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF (to_jsonb(NEW) - 'status') IS DISTINCT FROM (to_jsonb(OLD) - 'status') THEN
    RAISE EXCEPTION 'ML prediction observations are immutable' USING ERRCODE = '42501';
  END IF;
  IF OLD.status <> 'pending' OR NEW.status NOT IN ('evaluated', 'missed_data') THEN
    RAISE EXCEPTION 'Invalid ML prediction observation status transition' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS ml_prediction_observations_immutable ON public.ml_prediction_observations;
CREATE TRIGGER ml_prediction_observations_immutable
  BEFORE UPDATE ON public.ml_prediction_observations
  FOR EACH ROW EXECUTE FUNCTION public.guard_ml_prediction_observation_update();

ALTER TABLE public.ml_prediction_observations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ml_prediction_outcomes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ml_prediction_observations FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.ml_prediction_outcomes FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.ml_prediction_observations TO service_role;
GRANT SELECT, INSERT ON public.ml_prediction_outcomes TO service_role;

-- Read-only rollup for server-side model monitoring and future promotion gates.
CREATE OR REPLACE VIEW public.ml_model_prediction_performance
WITH (security_invoker = true)
AS
SELECT
  observation.model_version,
  observation.symbol,
  observation.timeframe,
  count(*)::bigint AS prediction_count,
  (count(*) FILTER (WHERE observation.status = 'pending'))::bigint AS pending_count,
  (count(*) FILTER (WHERE observation.status = 'evaluated'))::bigint AS evaluated_count,
  (count(*) FILTER (WHERE observation.status = 'missed_data'))::bigint AS missed_data_count,
  avg(outcome.class_correct::integer::double precision)
    FILTER (WHERE outcome.evaluation_status = 'evaluated') AS class_accuracy,
  avg(outcome.brier_score)
    FILTER (WHERE outcome.evaluation_status = 'evaluated') AS mean_brier_score,
  (count(*) FILTER (WHERE outcome.error_category = 'bullish_direction_error'))::bigint AS bullish_direction_errors,
  (count(*) FILTER (WHERE outcome.error_category = 'bearish_direction_error'))::bigint AS bearish_direction_errors,
  (count(*) FILTER (WHERE outcome.error_category = 'false_bullish_signal'))::bigint AS false_bullish_signals,
  (count(*) FILTER (WHERE outcome.error_category = 'false_bearish_signal'))::bigint AS false_bearish_signals,
  (count(*) FILTER (WHERE outcome.error_category = 'missed_bullish_move'))::bigint AS missed_bullish_moves,
  (count(*) FILTER (WHERE outcome.error_category = 'missed_bearish_move'))::bigint AS missed_bearish_moves,
  max(outcome.evaluated_at) AS last_outcome_at
FROM public.ml_prediction_observations AS observation
LEFT JOIN public.ml_prediction_outcomes AS outcome
  ON outcome.prediction_id = observation.id
GROUP BY observation.model_version, observation.symbol, observation.timeframe;

REVOKE ALL ON public.ml_model_prediction_performance FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.ml_model_prediction_performance TO service_role;

