-- Serialize deployments per instrument/timeframe and reject stale approval/rollback requests.
CREATE OR REPLACE FUNCTION public.record_ml_model_deployment_event(
  p_symbol text,
  p_timeframe text,
  p_model_version text,
  p_action text,
  p_reason text,
  p_actor_id uuid,
  p_expected_active_version text DEFAULT NULL
)
RETURNS public.ml_model_deployment_events
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  current_version text;
  inserted_event public.ml_model_deployment_events;
BEGIN
  IF p_action NOT IN ('approve', 'rollback')
    OR char_length(trim(p_reason)) NOT BETWEEN 3 AND 300
    OR p_actor_id IS NULL THEN
    RAISE EXCEPTION 'Invalid model deployment event request';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_symbol || ':' || p_timeframe, 0));

  SELECT model_version INTO current_version
  FROM public.ml_model_deployment_events
  WHERE symbol = p_symbol AND timeframe = p_timeframe
  ORDER BY created_at DESC, id DESC
  LIMIT 1;

  IF current_version IS DISTINCT FROM p_expected_active_version THEN
    RAISE EXCEPTION 'Active model deployment changed; refresh and retry';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.ml_model_artifacts
    WHERE symbol = p_symbol AND timeframe = p_timeframe AND version = p_model_version
  ) THEN
    RAISE EXCEPTION 'Requested model artifact does not exist';
  END IF;

  INSERT INTO public.ml_model_deployment_events (
    symbol, timeframe, model_version, action, reason, actor_id
  ) VALUES (
    p_symbol, p_timeframe, p_model_version, p_action, trim(p_reason), p_actor_id
  )
  RETURNING * INTO inserted_event;

  RETURN inserted_event;
END;
$$;

REVOKE ALL ON FUNCTION public.record_ml_model_deployment_event(text, text, text, text, text, uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_ml_model_deployment_event(text, text, text, text, text, uuid, text)
  TO service_role;
