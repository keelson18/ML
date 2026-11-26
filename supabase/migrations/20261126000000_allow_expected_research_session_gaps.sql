-- Reapply the current append function with explicit server-validated session-gap exceptions.
-- Applied migrations remain immutable; routine owner and service-role grants are preserved.
CREATE OR REPLACE FUNCTION public.append_research_collection_batch(
  p_experiment_id uuid,
  p_user_id uuid,
  p_symbol text,
  p_continuous boolean,
  p_series jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_parameters jsonb;
  v_status text;
  v_test_start bigint;
  v_first_collection boolean;
  v_state_symbol text;
  v_state_provider text;
  v_state_continuous boolean;
  v_state_start bigint;
  v_series jsonb;
  v_candle jsonb;
  v_existing jsonb;
  v_timeframe text;
  v_provider text;
  v_data_version text;
  v_fetched_at timestamptz;
  v_step bigint;
  v_time bigint;
  v_open numeric;
  v_high numeric;
  v_low numeric;
  v_close numeric;
  v_volume numeric;
  v_previous_input bigint;
  v_latest_stored bigint;
  v_total integer;
  v_first_time bigint;
  v_last_time bigint;
  v_new integer := 0;
  v_seen text[] := ARRAY[]::text[];
  v_providers text[] := ARRAY[]::text[];
  v_counts jsonb := '{}'::jsonb;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'service role required' USING ERRCODE = '42501';
  END IF;
  IF nullif(p_symbol, '') IS NULL OR p_series IS NULL OR jsonb_typeof(p_series) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'research collection batch is invalid or too large' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_series) <> 4 OR octet_length(p_series::text) > 4000000 THEN
    RAISE EXCEPTION 'research collection batch is invalid or too large' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('research-collection:' || p_experiment_id::text, 0));
  SELECT experiment.parameters, experiment.status
    INTO v_parameters, v_status
    FROM public.research_experiments experiment
    WHERE experiment.id = p_experiment_id AND experiment.user_id = p_user_id
    FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'owned research experiment not found' USING ERRCODE = '42501'; END IF;
  IF v_status NOT IN ('draft', 'completed') THEN RAISE EXCEPTION 'research experiment is not collectable' USING ERRCODE = '55000'; END IF;
  IF jsonb_typeof(v_parameters->'testStartTime') IS DISTINCT FROM 'number' THEN
    RAISE EXCEPTION 'registered test boundary is missing' USING ERRCODE = '22023';
  END IF;
  v_test_start := (v_parameters->>'testStartTime')::bigint;
  SELECT state.symbol, state.provider, state.continuous, state.test_start_time
    INTO v_state_symbol, v_state_provider, v_state_continuous, v_state_start
    FROM public.research_collection_state state WHERE state.experiment_id = p_experiment_id FOR UPDATE;
  v_first_collection := NOT FOUND;
  IF v_first_collection AND extract(epoch FROM clock_timestamp()) >= v_test_start THEN
    RAISE EXCEPTION 'research collection must be initialized before the registered holdout starts' USING ERRCODE = '55000';
  END IF;

  FOR v_series IN SELECT value FROM jsonb_array_elements(p_series) LOOP
    v_timeframe := v_series->>'timeframe';
    v_provider := nullif(v_series->>'provider', '');
    v_data_version := nullif(v_series->>'dataVersion', '');
    v_fetched_at := to_timestamp((v_series->>'fetchedAt')::numeric / 1000);
    v_step := CASE v_timeframe WHEN '15m' THEN 900 WHEN '1h' THEN 3600 WHEN '4h' THEN 14400 WHEN '1d' THEN 86400 ELSE NULL END;
    IF v_step IS NULL OR v_timeframe = ANY(v_seen) OR v_provider IS NULL OR v_data_version IS NULL
      OR jsonb_typeof(v_series->'candles') IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'research collection timeframe or provenance is invalid' USING ERRCODE = '22023';
    END IF;
    IF jsonb_array_length(v_series->'candles') < 1 OR jsonb_array_length(v_series->'candles') > 1000 THEN
      RAISE EXCEPTION 'research collection timeframe or provenance is invalid' USING ERRCODE = '22023';
    END IF;
    v_seen := array_append(v_seen, v_timeframe);
    v_providers := array_append(v_providers, v_provider);
    IF EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_series->'candles') AS candles(item)
      WHERE jsonb_typeof(item) IS DISTINCT FROM 'object'
        OR NOT (item ?& ARRAY['time','open','high','low','close','volume'])
        OR jsonb_typeof(item->'time') IS DISTINCT FROM 'number'
        OR jsonb_typeof(item->'open') IS DISTINCT FROM 'number' OR jsonb_typeof(item->'high') IS DISTINCT FROM 'number'
        OR jsonb_typeof(item->'low') IS DISTINCT FROM 'number' OR jsonb_typeof(item->'close') IS DISTINCT FROM 'number'
        OR jsonb_typeof(item->'volume') IS DISTINCT FROM 'number'
    ) THEN RAISE EXCEPTION 'research candle schema is invalid' USING ERRCODE = '22023'; END IF;

    SELECT max(candle_time) INTO v_latest_stored
      FROM public.research_collection_candles
      WHERE experiment_id = p_experiment_id AND timeframe = v_timeframe;
    v_previous_input := NULL;
    FOR v_candle IN SELECT candles.item FROM jsonb_array_elements(v_series->'candles') AS candles(item) ORDER BY (candles.item->>'time')::bigint LOOP
      v_time := (v_candle->>'time')::bigint;
      v_open := (v_candle->>'open')::numeric;
      v_high := (v_candle->>'high')::numeric;
      v_low := (v_candle->>'low')::numeric;
      v_close := (v_candle->>'close')::numeric;
      v_volume := (v_candle->>'volume')::numeric;
      IF (v_candle->>'time')::numeric <> trunc((v_candle->>'time')::numeric)
        OR v_time < 0 OR mod(v_time, v_step) <> 0 OR v_time + v_step > extract(epoch FROM clock_timestamp())
        OR v_open <= 0 OR v_high <= 0 OR v_low <= 0 OR v_close <= 0 OR v_volume < 0
        OR v_high < greatest(v_open, v_close, v_low) OR v_low > least(v_open, v_close, v_high)
        OR (v_previous_input IS NOT NULL AND v_time <= v_previous_input) THEN
        RAISE EXCEPTION 'research candle is invalid, open, misaligned, or unordered' USING ERRCODE = '22023';
      END IF;
      IF p_continuous AND v_previous_input IS NOT NULL AND v_time <> v_previous_input + v_step
        AND NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_series->'expectedGaps') = 'array' THEN v_series->'expectedGaps' ELSE '[]'::jsonb END) AS gaps(item)
          WHERE jsonb_typeof(gaps.item) = 'object'
            AND jsonb_typeof(gaps.item->'from') = 'number' AND jsonb_typeof(gaps.item->'to') = 'number'
            AND (gaps.item->>'from')::bigint = v_previous_input AND (gaps.item->>'to')::bigint = v_time
        ) THEN
        RAISE EXCEPTION 'research provider snapshot contains a candle gap' USING ERRCODE = '22023';
      END IF;
      v_previous_input := v_time;

      SELECT candle INTO v_existing FROM public.research_collection_candles
        WHERE experiment_id = p_experiment_id AND timeframe = v_timeframe AND candle_time = v_time;
      IF FOUND THEN
        IF v_existing IS DISTINCT FROM v_candle THEN
          RAISE EXCEPTION 'provider revised an already collected research candle' USING ERRCODE = '55000';
        END IF;
        CONTINUE;
      END IF;
      IF v_status = 'completed' THEN RAISE EXCEPTION 'completed research collections are immutable' USING ERRCODE = '55000'; END IF;
      IF p_continuous AND v_latest_stored IS NOT NULL AND v_time > v_latest_stored AND v_time <> v_latest_stored + v_step
        AND NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_series->'expectedGaps') = 'array' THEN v_series->'expectedGaps' ELSE '[]'::jsonb END) AS gaps(item)
          WHERE jsonb_typeof(gaps.item) = 'object'
            AND jsonb_typeof(gaps.item->'from') = 'number' AND jsonb_typeof(gaps.item->'to') = 'number'
            AND (gaps.item->>'from')::bigint = v_latest_stored AND (gaps.item->>'to')::bigint = v_time
        ) THEN
        RAISE EXCEPTION 'research collection missed provider candles; create a new experiment' USING ERRCODE = '22023';
      END IF;
      IF v_latest_stored IS NOT NULL AND v_time < v_latest_stored THEN
        RAISE EXCEPTION 'late historical research candle cannot be appended' USING ERRCODE = '55000';
      END IF;
      INSERT INTO public.research_collection_candles (
        experiment_id, user_id, symbol, timeframe, candle_time, candle,
        provider, source_data_version, source_fetched_at
      ) VALUES (
        p_experiment_id, p_user_id, p_symbol, v_timeframe, v_time, v_candle,
        v_provider, v_data_version, v_fetched_at
      );
      v_latest_stored := greatest(coalesce(v_latest_stored, v_time), v_time);
      v_new := v_new + 1;
    END LOOP;
    SELECT count(*), min(candle_time), max(candle_time) INTO v_total, v_first_time, v_last_time FROM public.research_collection_candles
      WHERE experiment_id = p_experiment_id AND timeframe = v_timeframe;
    v_counts := v_counts || jsonb_build_object(v_timeframe,
      jsonb_build_object('bars', v_total, 'firstTime', v_first_time, 'lastTime', v_last_time));
  END LOOP;
  IF cardinality(v_seen) <> 4 OR cardinality(ARRAY(SELECT DISTINCT provider FROM unnest(v_providers) AS providers(provider))) <> 1 THEN
    RAISE EXCEPTION 'research collection must contain the four required timeframes from one provider' USING ERRCODE = '22023';
  END IF;
  IF v_first_collection THEN
    INSERT INTO public.research_collection_state (experiment_id, user_id, symbol, provider, continuous, test_start_time)
      VALUES (p_experiment_id, p_user_id, p_symbol, v_providers[1], p_continuous, v_test_start);
  ELSIF v_state_symbol <> p_symbol OR v_state_provider <> v_providers[1]
    OR v_state_continuous IS DISTINCT FROM p_continuous OR v_state_start <> v_test_start THEN
    RAISE EXCEPTION 'research collection identity changed after initialization' USING ERRCODE = '55000';
  END IF;
  IF v_first_collection AND p_continuous AND (
    coalesce((v_counts #>> '{15m,bars}')::integer, 0) < 200 OR coalesce((v_counts #>> '{1h,bars}')::integer, 0) < 50
    OR coalesce((v_counts #>> '{4h,bars}')::integer, 0) < 50 OR coalesce((v_counts #>> '{1d,bars}')::integer, 0) < 50
  ) THEN RAISE EXCEPTION 'initial research baseline is too short for planner warmup' USING ERRCODE = '22023'; END IF;
  SELECT count(*) INTO v_total FROM public.research_collection_candles WHERE experiment_id = p_experiment_id;
  IF v_total > 20000 THEN RAISE EXCEPTION 'research collection exceeded its 20000-candle storage bound' USING ERRCODE = '54000'; END IF;
  RETURN jsonb_build_object('newCandles', v_new, 'counts', v_counts, 'initialized', true);
END;
$$;

REVOKE ALL ON FUNCTION public.append_research_collection_batch(uuid, uuid, text, boolean, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.append_research_collection_batch(uuid, uuid, text, boolean, jsonb) TO service_role;


