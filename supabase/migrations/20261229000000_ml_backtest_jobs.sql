-- Dedicated, private queue for the offline ML CSV backtesting workspace.
-- This is intentionally separate from public.backtest_runs (Trend Pullback replay).

CREATE TABLE public.ml_backtest_runs (
  id uuid PRIMARY KEY,
  created_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  request jsonb NOT NULL CHECK (octet_length(request::text) <= 16384),
  price_side text NOT NULL CHECK (price_side IN ('mid', 'bid-ask')),
  mid_object_key text,
  bid_object_key text,
  ask_object_key text,
  upload_bytes bigint NOT NULL CHECK (upload_bytes BETWEEN 1 AND 104857600),
  upload_sha256 text NOT NULL CHECK (upload_sha256 ~ '^[a-f0-9]{64}$'),
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'running', 'completed', 'failed', 'cancelled')),
  progress integer NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  result jsonb,
  error_code text CHECK (error_code IS NULL OR error_code IN (
    'invalid_dataset', 'insufficient_history', 'data_unavailable',
    'worker_error', 'worker_timeout', 'cancelled'
  )),
  cancellation_requested boolean NOT NULL DEFAULT false,
  attempt integer NOT NULL DEFAULT 0 CHECK (attempt BETWEEN 0 AND 3),
  worker_token uuid,
  lease_expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (price_side = 'mid' AND mid_object_key IS NOT NULL AND bid_object_key IS NULL AND ask_object_key IS NULL)
    OR
    (price_side = 'bid-ask' AND mid_object_key IS NULL AND bid_object_key IS NOT NULL AND ask_object_key IS NOT NULL)
  ),
  CHECK (
    (status = 'completed') = (result IS NOT NULL)
  ),
  CHECK (
    (status IN ('completed', 'failed', 'cancelled')) = (finished_at IS NOT NULL)
  )
);

CREATE INDEX ml_backtest_runs_queue_idx
  ON public.ml_backtest_runs(status, created_at) WHERE status = 'queued';
CREATE INDEX ml_backtest_runs_owner_created_idx
  ON public.ml_backtest_runs(created_by, created_at DESC);

ALTER TABLE public.ml_backtest_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ml_backtest_runs FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ml_backtest_runs TO service_role;

-- Private bucket: no authenticated or anonymous object policies are created.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'ml-backtest-private',
  'ml-backtest-private',
  false,
  52428800,
  ARRAY['text/csv', 'application/csv', 'text/plain', 'application/octet-stream']
)
ON CONFLICT (id) DO UPDATE SET
  public = false,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Queue only files already uploaded beneath the authenticated owner's run prefix.
CREATE FUNCTION public.enqueue_ml_backtest_run(
  p_id uuid,
  p_created_by uuid,
  p_request jsonb,
  p_price_side text,
  p_mid_object_key text,
  p_bid_object_key text,
  p_ask_object_key text,
  p_upload_bytes bigint,
  p_upload_sha256 text
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_prefix text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
    OR p_id IS NULL OR p_created_by IS NULL OR p_request IS NULL
    OR octet_length(p_request::text) > 16384
    OR p_request IS NULL OR jsonb_typeof(p_request) <> 'object'
    OR p_price_side IS NULL OR p_price_side NOT IN ('mid', 'bid-ask')
    OR p_upload_bytes IS NULL OR p_upload_bytes NOT BETWEEN 1 AND 104857600
    OR p_upload_sha256 IS NULL OR p_upload_sha256 !~ '^[a-f0-9]{64}    RAISE EXCEPTION 'invalid ML backtest request' USING ERRCODE = '22023';
  END IF;

  v_prefix := p_created_by::text || '/' || p_id::text || '/';
  IF (p_price_side = 'mid' AND (
      p_mid_object_key IS NULL OR p_bid_object_key IS NOT NULL OR p_ask_object_key IS NOT NULL
      OR left(p_mid_object_key, length(v_prefix)) <> v_prefix
    )) OR (p_price_side = 'bid-ask' AND (
      p_mid_object_key IS NOT NULL OR p_bid_object_key IS NULL OR p_ask_object_key IS NULL
      OR left(p_bid_object_key, length(v_prefix)) <> v_prefix
      OR left(p_ask_object_key, length(v_prefix)) <> v_prefix
    )) THEN
    RAISE EXCEPTION 'invalid ML backtest upload references' USING ERRCODE = '22023';
  END IF;

  IF (SELECT count(*) FROM public.ml_backtest_runs
      WHERE created_by = p_created_by AND status IN ('queued', 'running')) >= 2 THEN
    RAISE EXCEPTION 'ML backtest queue limit reached' USING ERRCODE = '54000';
  END IF;

  INSERT INTO public.ml_backtest_runs (
    id, created_by, request, price_side, mid_object_key, bid_object_key, ask_object_key,
    upload_bytes, upload_sha256
  ) VALUES (
    p_id, p_created_by, p_request, p_price_side, p_mid_object_key, p_bid_object_key,
    p_ask_object_key, p_upload_bytes, p_upload_sha256
  );
  RETURN p_id;
END;
$$;

CREATE FUNCTION public.claim_ml_backtest_run(p_lease_ms integer)
RETURNS SETOF public.ml_backtest_runs
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_id uuid;
  v_token uuid := gen_random_uuid();
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
    OR p_lease_ms NOT BETWEEN 10000 AND 300000 THEN
    RAISE EXCEPTION 'invalid ML backtest worker lease' USING ERRCODE = '22023';
  END IF;

  UPDATE public.ml_backtest_runs
    SET status = 'cancelled', error_code = 'cancelled', finished_at = now(),
        lease_expires_at = NULL, updated_at = now()
    WHERE status = 'running' AND cancellation_requested AND lease_expires_at <= now();

  UPDATE public.ml_backtest_runs
    SET status = 'failed', error_code = 'worker_error', finished_at = now(),
        lease_expires_at = NULL, updated_at = now()
    WHERE status = 'running' AND lease_expires_at <= now() AND attempt >= 3;

  UPDATE public.ml_backtest_runs
    SET status = 'queued', worker_token = NULL, lease_expires_at = NULL, updated_at = now()
    WHERE status = 'running' AND lease_expires_at <= now()
      AND attempt < 3 AND NOT cancellation_requested;

  SELECT id INTO v_id
    FROM public.ml_backtest_runs
    WHERE status = 'queued'
    ORDER BY created_at
    FOR UPDATE SKIP LOCKED
    LIMIT 1;

  IF v_id IS NULL THEN RETURN; END IF;

  RETURN QUERY
    UPDATE public.ml_backtest_runs AS run
      SET status = 'running', progress = 0, attempt = run.attempt + 1,
          worker_token = v_token,
          lease_expires_at = now() + make_interval(secs => p_lease_ms / 1000.0),
          started_at = coalesce(run.started_at, now()), updated_at = now()
      WHERE run.id = v_id
      RETURNING run.*;
END;
$$;

CREATE FUNCTION public.update_ml_backtest_run(
  p_id uuid,
  p_worker_token uuid,
  p_lease_ms integer,
  p_progress integer,
  p_status text DEFAULT 'running',
  p_result jsonb DEFAULT NULL,
  p_error_code text DEFAULT NULL
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_cancel boolean;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
    OR p_id IS NULL OR p_worker_token IS NULL
    OR p_lease_ms NOT BETWEEN 10000 AND 300000
    OR p_progress IS NULL OR p_progress NOT BETWEEN 0 AND 100
    OR p_status IS NULL OR p_status NOT IN ('running', 'completed', 'failed', 'cancelled')
    OR (p_status = 'completed' AND (p_result IS NULL OR octet_length(p_result::text) > 10485760))
    OR (p_status = 'failed' AND (p_error_code IS NULL OR p_error_code NOT IN (
      'invalid_dataset', 'insufficient_history', 'data_unavailable', 'worker_error', 'worker_timeout'
    ))) THEN
    RAISE EXCEPTION 'invalid ML backtest worker update' USING ERRCODE = '22023';
  END IF;

  SELECT cancellation_requested INTO v_cancel
    FROM public.ml_backtest_runs
    WHERE id = p_id AND worker_token = p_worker_token AND status = 'running'
    FOR UPDATE;

  IF NOT FOUND THEN RETURN false; END IF;

  IF v_cancel AND p_status = 'running' THEN
    UPDATE public.ml_backtest_runs
      SET status = 'cancelled', error_code = 'cancelled', progress = 100,
          finished_at = now(), lease_expires_at = NULL, updated_at = now()
      WHERE id = p_id AND worker_token = p_worker_token;
    RETURN true;
  END IF;

  UPDATE public.ml_backtest_runs
    SET status = p_status,
        progress = CASE WHEN p_status IN ('completed', 'failed', 'cancelled') THEN 100 ELSE p_progress END,
        result = CASE WHEN p_status = 'completed' THEN p_result ELSE NULL END,
        error_code = CASE WHEN p_status = 'failed' THEN p_error_code
                          WHEN p_status = 'cancelled' THEN 'cancelled' ELSE NULL END,
        finished_at = CASE WHEN p_status IN ('completed', 'failed', 'cancelled') THEN now() ELSE NULL END,
        lease_expires_at = CASE WHEN p_status = 'running'
          THEN now() + make_interval(secs => p_lease_ms / 1000.0) ELSE NULL END,
        updated_at = now()
    WHERE id = p_id AND worker_token = p_worker_token AND status = 'running';
  RETURN FOUND;
END;
$$;

CREATE FUNCTION public.request_ml_backtest_cancel(p_id uuid, p_created_by uuid)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' OR p_id IS NULL OR p_created_by IS NULL THEN
    RAISE EXCEPTION 'invalid ML backtest cancellation request' USING ERRCODE = '22023';
  END IF;

  UPDATE public.ml_backtest_runs
    SET status = CASE WHEN status = 'queued' THEN 'cancelled' ELSE status END,
        error_code = CASE WHEN status = 'queued' THEN 'cancelled' ELSE error_code END,
        cancellation_requested = true,
        progress = CASE WHEN status = 'queued' THEN 100 ELSE progress END,
        finished_at = CASE WHEN status = 'queued' THEN now() ELSE finished_at END,
        updated_at = now()
    WHERE id = p_id AND created_by = p_created_by AND status IN ('queued', 'running');
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.enqueue_ml_backtest_run(uuid, uuid, jsonb, text, text, text, text, bigint, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_ml_backtest_run(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_ml_backtest_run(uuid, uuid, integer, integer, text, jsonb, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.request_ml_backtest_cancel(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_ml_backtest_run(uuid, uuid, jsonb, text, text, text, text, bigint, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_ml_backtest_run(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.update_ml_backtest_run(uuid, uuid, integer, integer, text, jsonb, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.request_ml_backtest_cancel(uuid, uuid) TO service_role;
 THEN
    RAISE EXCEPTION 'invalid ML backtest request' USING ERRCODE = '22023';
  END IF;

  v_prefix := p_created_by::text || '/' || p_id::text || '/';
  IF (p_price_side = 'mid' AND (
      p_mid_object_key IS NULL OR p_bid_object_key IS NOT NULL OR p_ask_object_key IS NOT NULL
      OR left(p_mid_object_key, length(v_prefix)) <> v_prefix
    )) OR (p_price_side = 'bid-ask' AND (
      p_mid_object_key IS NOT NULL OR p_bid_object_key IS NULL OR p_ask_object_key IS NULL
      OR left(p_bid_object_key, length(v_prefix)) <> v_prefix
      OR left(p_ask_object_key, length(v_prefix)) <> v_prefix
    )) THEN
    RAISE EXCEPTION 'invalid ML backtest upload references' USING ERRCODE = '22023';
  END IF;

  IF (SELECT count(*) FROM public.ml_backtest_runs
      WHERE created_by = p_created_by AND status IN ('queued', 'running')) >= 2 THEN
    RAISE EXCEPTION 'ML backtest queue limit reached' USING ERRCODE = '54000';
  END IF;

  INSERT INTO public.ml_backtest_runs (
    id, created_by, request, price_side, mid_object_key, bid_object_key, ask_object_key,
    upload_bytes, upload_sha256
  ) VALUES (
    p_id, p_created_by, p_request, p_price_side, p_mid_object_key, p_bid_object_key,
    p_ask_object_key, p_upload_bytes, p_upload_sha256
  );
  RETURN p_id;
END;
$$;

CREATE FUNCTION public.claim_ml_backtest_run(p_lease_ms integer)
RETURNS SETOF public.ml_backtest_runs
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_id uuid;
  v_token uuid := gen_random_uuid();
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
    OR p_lease_ms NOT BETWEEN 10000 AND 300000 THEN
    RAISE EXCEPTION 'invalid ML backtest worker lease' USING ERRCODE = '22023';
  END IF;

  UPDATE public.ml_backtest_runs
    SET status = 'cancelled', error_code = 'cancelled', finished_at = now(),
        lease_expires_at = NULL, updated_at = now()
    WHERE status = 'running' AND cancellation_requested AND lease_expires_at <= now();

  UPDATE public.ml_backtest_runs
    SET status = 'failed', error_code = 'worker_error', finished_at = now(),
        lease_expires_at = NULL, updated_at = now()
    WHERE status = 'running' AND lease_expires_at <= now() AND attempt >= 3;

  UPDATE public.ml_backtest_runs
    SET status = 'queued', worker_token = NULL, lease_expires_at = NULL, updated_at = now()
    WHERE status = 'running' AND lease_expires_at <= now()
      AND attempt < 3 AND NOT cancellation_requested;

  SELECT id INTO v_id
    FROM public.ml_backtest_runs
    WHERE status = 'queued'
    ORDER BY created_at
    FOR UPDATE SKIP LOCKED
    LIMIT 1;

  IF v_id IS NULL THEN RETURN; END IF;

  RETURN QUERY
    UPDATE public.ml_backtest_runs AS run
      SET status = 'running', progress = 0, attempt = run.attempt + 1,
          worker_token = v_token,
          lease_expires_at = now() + make_interval(secs => p_lease_ms / 1000.0),
          started_at = coalesce(run.started_at, now()), updated_at = now()
      WHERE run.id = v_id
      RETURNING run.*;
END;
$$;

CREATE FUNCTION public.update_ml_backtest_run(
  p_id uuid,
  p_worker_token uuid,
  p_lease_ms integer,
  p_progress integer,
  p_status text DEFAULT 'running',
  p_result jsonb DEFAULT NULL,
  p_error_code text DEFAULT NULL
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_cancel boolean;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
    OR p_id IS NULL OR p_worker_token IS NULL
    OR p_lease_ms NOT BETWEEN 10000 AND 300000
    OR p_progress NOT BETWEEN 0 AND 100
    OR p_status NOT IN ('running', 'completed', 'failed', 'cancelled')
    OR (p_status = 'completed' AND (p_result IS NULL OR octet_length(p_result::text) > 10485760))
    OR (p_status = 'failed' AND p_error_code NOT IN (
      'invalid_dataset', 'insufficient_history', 'data_unavailable', 'worker_error', 'worker_timeout'
    )) THEN
    RAISE EXCEPTION 'invalid ML backtest worker update' USING ERRCODE = '22023';
  END IF;

  SELECT cancellation_requested INTO v_cancel
    FROM public.ml_backtest_runs
    WHERE id = p_id AND worker_token = p_worker_token AND status = 'running'
    FOR UPDATE;

  IF NOT FOUND THEN RETURN false; END IF;

  IF v_cancel AND p_status = 'running' THEN
    UPDATE public.ml_backtest_runs
      SET status = 'cancelled', error_code = 'cancelled', progress = 100,
          finished_at = now(), lease_expires_at = NULL, updated_at = now()
      WHERE id = p_id AND worker_token = p_worker_token;
    RETURN true;
  END IF;

  UPDATE public.ml_backtest_runs
    SET status = p_status,
        progress = CASE WHEN p_status IN ('completed', 'failed', 'cancelled') THEN 100 ELSE p_progress END,
        result = CASE WHEN p_status = 'completed' THEN p_result ELSE NULL END,
        error_code = CASE WHEN p_status = 'failed' THEN p_error_code
                          WHEN p_status = 'cancelled' THEN 'cancelled' ELSE NULL END,
        finished_at = CASE WHEN p_status IN ('completed', 'failed', 'cancelled') THEN now() ELSE NULL END,
        lease_expires_at = CASE WHEN p_status = 'running'
          THEN now() + make_interval(secs => p_lease_ms / 1000.0) ELSE NULL END,
        updated_at = now()
    WHERE id = p_id AND worker_token = p_worker_token AND status = 'running';
  RETURN FOUND;
END;
$$;

CREATE FUNCTION public.request_ml_backtest_cancel(p_id uuid, p_created_by uuid)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' OR p_id IS NULL OR p_created_by IS NULL THEN
    RAISE EXCEPTION 'invalid ML backtest cancellation request' USING ERRCODE = '22023';
  END IF;

  UPDATE public.ml_backtest_runs
    SET status = CASE WHEN status = 'queued' THEN 'cancelled' ELSE status END,
        error_code = CASE WHEN status = 'queued' THEN 'cancelled' ELSE error_code END,
        cancellation_requested = true,
        progress = CASE WHEN status = 'queued' THEN 100 ELSE progress END,
        finished_at = CASE WHEN status = 'queued' THEN now() ELSE finished_at END,
        updated_at = now()
    WHERE id = p_id AND created_by = p_created_by AND status IN ('queued', 'running');
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.enqueue_ml_backtest_run(uuid, uuid, jsonb, text, text, text, text, bigint, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_ml_backtest_run(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_ml_backtest_run(uuid, uuid, integer, integer, text, jsonb, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.request_ml_backtest_cancel(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_ml_backtest_run(uuid, uuid, jsonb, text, text, text, text, bigint, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_ml_backtest_run(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.update_ml_backtest_run(uuid, uuid, integer, integer, text, jsonb, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.request_ml_backtest_cancel(uuid, uuid) TO service_role;
 THEN
    RAISE EXCEPTION 'invalid ML backtest request' USING ERRCODE = '22023';
  END IF;

  v_prefix := p_created_by::text || '/' || p_id::text || '/';
  IF (p_price_side = 'mid' AND (
      p_mid_object_key IS NULL OR p_bid_object_key IS NOT NULL OR p_ask_object_key IS NOT NULL
      OR left(p_mid_object_key, length(v_prefix)) <> v_prefix
    )) OR (p_price_side = 'bid-ask' AND (
      p_mid_object_key IS NOT NULL OR p_bid_object_key IS NULL OR p_ask_object_key IS NULL
      OR left(p_bid_object_key, length(v_prefix)) <> v_prefix
      OR left(p_ask_object_key, length(v_prefix)) <> v_prefix
    )) THEN
    RAISE EXCEPTION 'invalid ML backtest upload references' USING ERRCODE = '22023';
  END IF;

  IF (SELECT count(*) FROM public.ml_backtest_runs
      WHERE created_by = p_created_by AND status IN ('queued', 'running')) >= 2 THEN
    RAISE EXCEPTION 'ML backtest queue limit reached' USING ERRCODE = '54000';
  END IF;

  INSERT INTO public.ml_backtest_runs (
    id, created_by, request, price_side, mid_object_key, bid_object_key, ask_object_key,
    upload_bytes, upload_sha256
  ) VALUES (
    p_id, p_created_by, p_request, p_price_side, p_mid_object_key, p_bid_object_key,
    p_ask_object_key, p_upload_bytes, p_upload_sha256
  );
  RETURN p_id;
END;
$$;

CREATE FUNCTION public.claim_ml_backtest_run(p_lease_ms integer)
RETURNS SETOF public.ml_backtest_runs
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_id uuid;
  v_token uuid := gen_random_uuid();
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
    OR p_lease_ms NOT BETWEEN 10000 AND 300000 THEN
    RAISE EXCEPTION 'invalid ML backtest worker lease' USING ERRCODE = '22023';
  END IF;

  UPDATE public.ml_backtest_runs
    SET status = 'cancelled', error_code = 'cancelled', finished_at = now(),
        lease_expires_at = NULL, updated_at = now()
    WHERE status = 'running' AND cancellation_requested AND lease_expires_at <= now();

  UPDATE public.ml_backtest_runs
    SET status = 'failed', error_code = 'worker_error', finished_at = now(),
        lease_expires_at = NULL, updated_at = now()
    WHERE status = 'running' AND lease_expires_at <= now() AND attempt >= 3;

  UPDATE public.ml_backtest_runs
    SET status = 'queued', worker_token = NULL, lease_expires_at = NULL, updated_at = now()
    WHERE status = 'running' AND lease_expires_at <= now()
      AND attempt < 3 AND NOT cancellation_requested;

  SELECT id INTO v_id
    FROM public.ml_backtest_runs
    WHERE status = 'queued'
    ORDER BY created_at
    FOR UPDATE SKIP LOCKED
    LIMIT 1;

  IF v_id IS NULL THEN RETURN; END IF;

  RETURN QUERY
    UPDATE public.ml_backtest_runs AS run
      SET status = 'running', progress = 0, attempt = run.attempt + 1,
          worker_token = v_token,
          lease_expires_at = now() + make_interval(secs => p_lease_ms / 1000.0),
          started_at = coalesce(run.started_at, now()), updated_at = now()
      WHERE run.id = v_id
      RETURNING run.*;
END;
$$;

CREATE FUNCTION public.update_ml_backtest_run(
  p_id uuid,
  p_worker_token uuid,
  p_lease_ms integer,
  p_progress integer,
  p_status text DEFAULT 'running',
  p_result jsonb DEFAULT NULL,
  p_error_code text DEFAULT NULL
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_cancel boolean;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
    OR p_id IS NULL OR p_worker_token IS NULL
    OR p_lease_ms NOT BETWEEN 10000 AND 300000
    OR p_progress IS NULL OR p_progress NOT BETWEEN 0 AND 100
    OR p_status IS NULL OR p_status NOT IN ('running', 'completed', 'failed', 'cancelled')
    OR (p_status = 'completed' AND (p_result IS NULL OR octet_length(p_result::text) > 10485760))
    OR (p_status = 'failed' AND (p_error_code IS NULL OR p_error_code NOT IN (
      'invalid_dataset', 'insufficient_history', 'data_unavailable', 'worker_error', 'worker_timeout'
    ))) THEN
    RAISE EXCEPTION 'invalid ML backtest worker update' USING ERRCODE = '22023';
  END IF;

  SELECT cancellation_requested INTO v_cancel
    FROM public.ml_backtest_runs
    WHERE id = p_id AND worker_token = p_worker_token AND status = 'running'
    FOR UPDATE;

  IF NOT FOUND THEN RETURN false; END IF;

  IF v_cancel AND p_status = 'running' THEN
    UPDATE public.ml_backtest_runs
      SET status = 'cancelled', error_code = 'cancelled', progress = 100,
          finished_at = now(), lease_expires_at = NULL, updated_at = now()
      WHERE id = p_id AND worker_token = p_worker_token;
    RETURN true;
  END IF;

  UPDATE public.ml_backtest_runs
    SET status = p_status,
        progress = CASE WHEN p_status IN ('completed', 'failed', 'cancelled') THEN 100 ELSE p_progress END,
        result = CASE WHEN p_status = 'completed' THEN p_result ELSE NULL END,
        error_code = CASE WHEN p_status = 'failed' THEN p_error_code
                          WHEN p_status = 'cancelled' THEN 'cancelled' ELSE NULL END,
        finished_at = CASE WHEN p_status IN ('completed', 'failed', 'cancelled') THEN now() ELSE NULL END,
        lease_expires_at = CASE WHEN p_status = 'running'
          THEN now() + make_interval(secs => p_lease_ms / 1000.0) ELSE NULL END,
        updated_at = now()
    WHERE id = p_id AND worker_token = p_worker_token AND status = 'running';
  RETURN FOUND;
END;
$$;

CREATE FUNCTION public.request_ml_backtest_cancel(p_id uuid, p_created_by uuid)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' OR p_id IS NULL OR p_created_by IS NULL THEN
    RAISE EXCEPTION 'invalid ML backtest cancellation request' USING ERRCODE = '22023';
  END IF;

  UPDATE public.ml_backtest_runs
    SET status = CASE WHEN status = 'queued' THEN 'cancelled' ELSE status END,
        error_code = CASE WHEN status = 'queued' THEN 'cancelled' ELSE error_code END,
        cancellation_requested = true,
        progress = CASE WHEN status = 'queued' THEN 100 ELSE progress END,
        finished_at = CASE WHEN status = 'queued' THEN now() ELSE finished_at END,
        updated_at = now()
    WHERE id = p_id AND created_by = p_created_by AND status IN ('queued', 'running');
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.enqueue_ml_backtest_run(uuid, uuid, jsonb, text, text, text, text, bigint, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_ml_backtest_run(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_ml_backtest_run(uuid, uuid, integer, integer, text, jsonb, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.request_ml_backtest_cancel(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_ml_backtest_run(uuid, uuid, jsonb, text, text, text, text, bigint, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_ml_backtest_run(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.update_ml_backtest_run(uuid, uuid, integer, integer, text, jsonb, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.request_ml_backtest_cancel(uuid, uuid) TO service_role;
 THEN
    RAISE EXCEPTION 'invalid ML backtest request' USING ERRCODE = '22023';
  END IF;

  v_prefix := p_created_by::text || '/' || p_id::text || '/';
  IF (p_price_side = 'mid' AND (
      p_mid_object_key IS NULL OR p_bid_object_key IS NOT NULL OR p_ask_object_key IS NOT NULL
      OR left(p_mid_object_key, length(v_prefix)) <> v_prefix
    )) OR (p_price_side = 'bid-ask' AND (
      p_mid_object_key IS NOT NULL OR p_bid_object_key IS NULL OR p_ask_object_key IS NULL
      OR left(p_bid_object_key, length(v_prefix)) <> v_prefix
      OR left(p_ask_object_key, length(v_prefix)) <> v_prefix
    )) THEN
    RAISE EXCEPTION 'invalid ML backtest upload references' USING ERRCODE = '22023';
  END IF;

  IF (SELECT count(*) FROM public.ml_backtest_runs
      WHERE created_by = p_created_by AND status IN ('queued', 'running')) >= 2 THEN
    RAISE EXCEPTION 'ML backtest queue limit reached' USING ERRCODE = '54000';
  END IF;

  INSERT INTO public.ml_backtest_runs (
    id, created_by, request, price_side, mid_object_key, bid_object_key, ask_object_key,
    upload_bytes, upload_sha256
  ) VALUES (
    p_id, p_created_by, p_request, p_price_side, p_mid_object_key, p_bid_object_key,
    p_ask_object_key, p_upload_bytes, p_upload_sha256
  );
  RETURN p_id;
END;
$$;

CREATE FUNCTION public.claim_ml_backtest_run(p_lease_ms integer)
RETURNS SETOF public.ml_backtest_runs
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_id uuid;
  v_token uuid := gen_random_uuid();
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
    OR p_lease_ms NOT BETWEEN 10000 AND 300000 THEN
    RAISE EXCEPTION 'invalid ML backtest worker lease' USING ERRCODE = '22023';
  END IF;

  UPDATE public.ml_backtest_runs
    SET status = 'cancelled', error_code = 'cancelled', finished_at = now(),
        lease_expires_at = NULL, updated_at = now()
    WHERE status = 'running' AND cancellation_requested AND lease_expires_at <= now();

  UPDATE public.ml_backtest_runs
    SET status = 'failed', error_code = 'worker_error', finished_at = now(),
        lease_expires_at = NULL, updated_at = now()
    WHERE status = 'running' AND lease_expires_at <= now() AND attempt >= 3;

  UPDATE public.ml_backtest_runs
    SET status = 'queued', worker_token = NULL, lease_expires_at = NULL, updated_at = now()
    WHERE status = 'running' AND lease_expires_at <= now()
      AND attempt < 3 AND NOT cancellation_requested;

  SELECT id INTO v_id
    FROM public.ml_backtest_runs
    WHERE status = 'queued'
    ORDER BY created_at
    FOR UPDATE SKIP LOCKED
    LIMIT 1;

  IF v_id IS NULL THEN RETURN; END IF;

  RETURN QUERY
    UPDATE public.ml_backtest_runs AS run
      SET status = 'running', progress = 0, attempt = run.attempt + 1,
          worker_token = v_token,
          lease_expires_at = now() + make_interval(secs => p_lease_ms / 1000.0),
          started_at = coalesce(run.started_at, now()), updated_at = now()
      WHERE run.id = v_id
      RETURNING run.*;
END;
$$;

CREATE FUNCTION public.update_ml_backtest_run(
  p_id uuid,
  p_worker_token uuid,
  p_lease_ms integer,
  p_progress integer,
  p_status text DEFAULT 'running',
  p_result jsonb DEFAULT NULL,
  p_error_code text DEFAULT NULL
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_cancel boolean;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
    OR p_id IS NULL OR p_worker_token IS NULL
    OR p_lease_ms NOT BETWEEN 10000 AND 300000
    OR p_progress NOT BETWEEN 0 AND 100
    OR p_status NOT IN ('running', 'completed', 'failed', 'cancelled')
    OR (p_status = 'completed' AND (p_result IS NULL OR octet_length(p_result::text) > 10485760))
    OR (p_status = 'failed' AND p_error_code NOT IN (
      'invalid_dataset', 'insufficient_history', 'data_unavailable', 'worker_error', 'worker_timeout'
    )) THEN
    RAISE EXCEPTION 'invalid ML backtest worker update' USING ERRCODE = '22023';
  END IF;

  SELECT cancellation_requested INTO v_cancel
    FROM public.ml_backtest_runs
    WHERE id = p_id AND worker_token = p_worker_token AND status = 'running'
    FOR UPDATE;

  IF NOT FOUND THEN RETURN false; END IF;

  IF v_cancel AND p_status = 'running' THEN
    UPDATE public.ml_backtest_runs
      SET status = 'cancelled', error_code = 'cancelled', progress = 100,
          finished_at = now(), lease_expires_at = NULL, updated_at = now()
      WHERE id = p_id AND worker_token = p_worker_token;
    RETURN true;
  END IF;

  UPDATE public.ml_backtest_runs
    SET status = p_status,
        progress = CASE WHEN p_status IN ('completed', 'failed', 'cancelled') THEN 100 ELSE p_progress END,
        result = CASE WHEN p_status = 'completed' THEN p_result ELSE NULL END,
        error_code = CASE WHEN p_status = 'failed' THEN p_error_code
                          WHEN p_status = 'cancelled' THEN 'cancelled' ELSE NULL END,
        finished_at = CASE WHEN p_status IN ('completed', 'failed', 'cancelled') THEN now() ELSE NULL END,
        lease_expires_at = CASE WHEN p_status = 'running'
          THEN now() + make_interval(secs => p_lease_ms / 1000.0) ELSE NULL END,
        updated_at = now()
    WHERE id = p_id AND worker_token = p_worker_token AND status = 'running';
  RETURN FOUND;
END;
$$;

CREATE FUNCTION public.request_ml_backtest_cancel(p_id uuid, p_created_by uuid)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' OR p_id IS NULL OR p_created_by IS NULL THEN
    RAISE EXCEPTION 'invalid ML backtest cancellation request' USING ERRCODE = '22023';
  END IF;

  UPDATE public.ml_backtest_runs
    SET status = CASE WHEN status = 'queued' THEN 'cancelled' ELSE status END,
        error_code = CASE WHEN status = 'queued' THEN 'cancelled' ELSE error_code END,
        cancellation_requested = true,
        progress = CASE WHEN status = 'queued' THEN 100 ELSE progress END,
        finished_at = CASE WHEN status = 'queued' THEN now() ELSE finished_at END,
        updated_at = now()
    WHERE id = p_id AND created_by = p_created_by AND status IN ('queued', 'running');
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.enqueue_ml_backtest_run(uuid, uuid, jsonb, text, text, text, text, bigint, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_ml_backtest_run(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_ml_backtest_run(uuid, uuid, integer, integer, text, jsonb, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.request_ml_backtest_cancel(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_ml_backtest_run(uuid, uuid, jsonb, text, text, text, text, bigint, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_ml_backtest_run(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.update_ml_backtest_run(uuid, uuid, integer, integer, text, jsonb, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.request_ml_backtest_cancel(uuid, uuid) TO service_role;
