-- Durable, owner-scoped paper backtest jobs with fenced worker leases.
CREATE TABLE public.backtest_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  request jsonb NOT NULL CHECK (octet_length(request::text) <= 16384),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'completed', 'failed', 'cancelled')),
  progress integer NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  result jsonb,
  error_code text CHECK (error_code IS NULL OR error_code IN ('data_unavailable', 'insufficient_history', 'worker_error', 'worker_timeout')),
  cancellation_requested boolean NOT NULL DEFAULT false,
  attempt integer NOT NULL DEFAULT 0 CHECK (attempt BETWEEN 0 AND 3),
  worker_token uuid,
  lease_expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'completed') = (result IS NOT NULL)),
  CHECK ((status IN ('completed', 'failed', 'cancelled')) = (finished_at IS NOT NULL))
);

CREATE INDEX backtest_runs_user_created_idx ON public.backtest_runs(user_id, created_at DESC);
CREATE INDEX backtest_runs_queue_idx ON public.backtest_runs(status, created_at) WHERE status = 'queued';
ALTER TABLE public.backtest_runs ENABLE ROW LEVEL SECURITY;
CREATE POLICY backtest_runs_owner_read ON public.backtest_runs
  FOR SELECT TO authenticated USING (user_id = auth.uid());
REVOKE ALL ON public.backtest_runs FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.backtest_runs TO authenticated;
GRANT SELECT ON public.backtest_runs TO service_role;

-- Keep closed provider candles private to the user who requested the historical run.
CREATE TABLE public.backtest_candle_cache (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('massive', 'twelvedata')),
  source_instrument text NOT NULL CHECK (length(source_instrument) BETWEEN 1 AND 64),
  timeframe text NOT NULL CHECK (timeframe IN ('1m', '3m', '5m', '15m', '30m', '1h', '4h', '1d', '1w', '1M')),
  data_hash text NOT NULL CHECK (data_hash ~ '^[a-f0-9]{64}$'),
  candle_time bigint NOT NULL CHECK (candle_time > 0),
  open double precision NOT NULL CHECK (open > 0),
  high double precision NOT NULL CHECK (high > 0),
  low double precision NOT NULL CHECK (low > 0),
  close double precision NOT NULL CHECK (close > 0),
  volume double precision NOT NULL CHECK (volume >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, provider, source_instrument, timeframe, data_hash, candle_time),
  CHECK (high >= greatest(open, close) AND low <= least(open, close) AND high >= low)
);
CREATE INDEX backtest_candle_cache_user_range_idx
  ON public.backtest_candle_cache(user_id, source_instrument, timeframe, candle_time);
ALTER TABLE public.backtest_candle_cache ENABLE ROW LEVEL SECURITY;
CREATE POLICY backtest_candle_cache_owner_read ON public.backtest_candle_cache
  FOR SELECT TO authenticated USING (user_id = auth.uid());
REVOKE ALL ON public.backtest_candle_cache FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.backtest_candle_cache TO authenticated;
GRANT SELECT, INSERT ON public.backtest_candle_cache TO service_role;

-- Enqueue only after the API authenticated the owner; impose a small active-job bound per user.
CREATE FUNCTION public.enqueue_backtest_run(p_user_id uuid, p_request jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth, pg_temp AS $$
DECLARE v_id uuid;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' OR p_user_id IS NULL OR p_request IS NULL
    OR octet_length(p_request::text) > 16384 THEN
    RAISE EXCEPTION 'invalid backtest request' USING ERRCODE = '22023';
  END IF;
  IF (SELECT count(*) FROM public.backtest_runs
      WHERE user_id = p_user_id AND status IN ('queued', 'running')) >= 2 THEN
    RAISE EXCEPTION 'backtest queue limit reached' USING ERRCODE = '54000';
  END IF;
  INSERT INTO public.backtest_runs(user_id, request) VALUES (p_user_id, p_request) RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

-- Claim one queued job atomically; stale workers cannot update after their lease is replaced.
CREATE FUNCTION public.claim_backtest_run(p_lease_ms integer)
RETURNS SETOF public.backtest_runs LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth, pg_temp AS $$
DECLARE v_id uuid; v_token uuid := gen_random_uuid();
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' OR p_lease_ms NOT BETWEEN 10000 AND 300000 THEN
    RAISE EXCEPTION 'invalid backtest worker lease' USING ERRCODE = '22023';
  END IF;
  UPDATE public.backtest_runs SET status = 'cancelled', finished_at = now(), lease_expires_at = NULL, updated_at = now()
    WHERE status = 'running' AND cancellation_requested AND lease_expires_at <= now();
  UPDATE public.backtest_runs SET status = 'failed', error_code = 'worker_error', finished_at = now(), updated_at = now()
    WHERE status = 'running' AND lease_expires_at <= now() AND attempt >= 3;
  UPDATE public.backtest_runs SET status = 'queued', worker_token = NULL, lease_expires_at = NULL, updated_at = now()
    WHERE status = 'running' AND lease_expires_at <= now() AND attempt < 3;
  SELECT id INTO v_id FROM public.backtest_runs WHERE status = 'queued'
    ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1;
  IF v_id IS NULL THEN RETURN; END IF;
  RETURN QUERY UPDATE public.backtest_runs AS run
    SET status = 'running', progress = 0, attempt = run.attempt + 1,
        worker_token = v_token, lease_expires_at = now() + make_interval(secs => p_lease_ms / 1000.0),
        started_at = coalesce(run.started_at, now()), updated_at = now()
    WHERE run.id = v_id RETURNING run.*;
END;
$$;

-- Progress, lease renewal, cancellation completion, and immutable terminal result are one fenced update.
CREATE FUNCTION public.update_backtest_run(
  p_id uuid, p_worker_token uuid, p_lease_ms integer, p_progress integer,
  p_status text DEFAULT 'running', p_result jsonb DEFAULT NULL, p_error_code text DEFAULT NULL
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth, pg_temp AS $$
DECLARE v_cancel boolean;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' OR p_id IS NULL OR p_worker_token IS NULL
    OR p_lease_ms IS NULL OR p_lease_ms NOT BETWEEN 10000 AND 300000 OR p_progress IS NULL OR p_progress NOT BETWEEN 0 AND 100
    OR p_status IS NULL OR p_status NOT IN ('running', 'completed', 'failed', 'cancelled')
    OR (p_status = 'completed' AND (p_result IS NULL OR octet_length(p_result::text) > 10485760))
    OR (p_status = 'failed' AND (p_error_code IS NULL OR p_error_code NOT IN ('data_unavailable', 'insufficient_history', 'worker_error', 'worker_timeout'))) THEN
    RAISE EXCEPTION 'invalid backtest worker update' USING ERRCODE = '22023';
  END IF;
  SELECT cancellation_requested INTO v_cancel FROM public.backtest_runs
    WHERE id = p_id AND status = 'running' AND worker_token = p_worker_token
      AND lease_expires_at > now() FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE public.backtest_runs SET
    status = CASE WHEN v_cancel THEN 'cancelled' ELSE p_status END,
    progress = CASE WHEN p_status = 'completed' AND NOT v_cancel THEN 100 ELSE p_progress END,
    result = CASE WHEN p_status = 'completed' AND NOT v_cancel THEN p_result ELSE NULL END,
    error_code = CASE WHEN v_cancel THEN NULL ELSE p_error_code END,
    finished_at = CASE WHEN p_status <> 'running' OR v_cancel THEN now() ELSE NULL END,
    lease_expires_at = CASE WHEN p_status <> 'running' OR v_cancel THEN NULL ELSE now() + make_interval(secs => p_lease_ms / 1000.0) END,
    updated_at = now()
    WHERE id = p_id AND worker_token = p_worker_token;
  RETURN true;
END;
$$;

-- Owners can cancel only their own jobs; queued jobs stop immediately and active jobs are signalled.
CREATE FUNCTION public.cancel_backtest_run(p_id uuid, p_user_id uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth, pg_temp AS $$
DECLARE v_status text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' OR p_id IS NULL OR p_user_id IS NULL THEN
    RAISE EXCEPTION 'invalid backtest cancellation request' USING ERRCODE = '22023';
  END IF;
  UPDATE public.backtest_runs SET
    status = CASE WHEN status = 'queued' THEN 'cancelled' ELSE status END,
    cancellation_requested = true,
    finished_at = CASE WHEN status = 'queued' THEN now() ELSE finished_at END,
    updated_at = now()
    WHERE id = p_id AND user_id = p_user_id AND status IN ('queued', 'running')
    RETURNING status INTO v_status;
  IF v_status IS NOT NULL THEN RETURN v_status; END IF;
  SELECT status INTO v_status FROM public.backtest_runs WHERE id = p_id AND user_id = p_user_id;
  RETURN v_status;
END;
$$;

REVOKE ALL ON FUNCTION public.enqueue_backtest_run(uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_backtest_run(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_backtest_run(uuid, uuid, integer, integer, text, jsonb, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cancel_backtest_run(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_backtest_run(uuid, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_backtest_run(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.update_backtest_run(uuid, uuid, integer, integer, text, jsonb, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.cancel_backtest_run(uuid, uuid) TO service_role;
