-- Append-only deployment history for controlled model promotion and rollback.
-- Artifacts remain immutable; this table records which validated version is active.
CREATE TABLE IF NOT EXISTS public.ml_model_deployment_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  symbol text NOT NULL,
  timeframe text NOT NULL,
  model_version text NOT NULL,
  action text NOT NULL CHECK (action IN ('approve', 'rollback')),
  reason text NOT NULL CHECK (char_length(trim(reason)) BETWEEN 3 AND 300),
  actor_id uuid NOT NULL REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (symbol, timeframe, model_version)
    REFERENCES public.ml_model_artifacts(symbol, timeframe, version)
);

CREATE INDEX IF NOT EXISTS ml_model_deployment_events_active_lookup
  ON public.ml_model_deployment_events (symbol, timeframe, created_at DESC);

ALTER TABLE public.ml_model_deployment_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ml_model_deployment_events FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.ml_model_deployment_events TO service_role;

CREATE OR REPLACE FUNCTION public.reject_ml_model_deployment_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  RAISE EXCEPTION 'ML model deployment history is append-only';
END;
$$;

CREATE TRIGGER ml_model_deployment_events_no_update_delete
  BEFORE UPDATE OR DELETE ON public.ml_model_deployment_events
  FOR EACH ROW EXECUTE FUNCTION public.reject_ml_model_deployment_mutation();

CREATE TRIGGER ml_model_deployment_events_no_truncate
  BEFORE TRUNCATE ON public.ml_model_deployment_events
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_ml_model_deployment_mutation();

COMMENT ON TABLE public.ml_model_deployment_events IS
  'Append-only audit log of admin-approved model activations and explicit rollbacks. The latest event per symbol/timeframe is the active model pointer.';
