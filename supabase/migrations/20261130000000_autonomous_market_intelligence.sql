-- Persist global informational market analysis and signals. Historic paper records
-- remain available for audit, but browser sessions can no longer mutate them.
CREATE TABLE IF NOT EXISTS public.market_analysis_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key text NOT NULL UNIQUE CHECK (idempotency_key ~ '^[a-f0-9]{64}$'),
  symbol text NOT NULL CHECK (symbol ~ '^[A-Z0-9._-]{1,20}$'),
  asset_class text NOT NULL CHECK (asset_class IN ('crypto', 'commodity', 'forex', 'index', 'stock')),
  timeframe text NOT NULL CHECK (timeframe IN ('1m', '3m', '5m', '15m', '30m', '1h', '4h', '1d', '1w', '1M')),
  candle_time timestamptz NOT NULL,
  provider text NOT NULL CHECK (length(provider) BETWEEN 1 AND 40),
  dataset_id text NOT NULL CHECK (length(dataset_id) BETWEEN 1 AND 200),
  decision jsonb NOT NULL CHECK (octet_length(decision::text) <= 131072),
  engine_versions jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (symbol, timeframe, candle_time, idempotency_key)
);
CREATE INDEX IF NOT EXISTS market_analysis_runs_recent_idx
  ON public.market_analysis_runs(symbol, timeframe, candle_time DESC);

CREATE TABLE IF NOT EXISTS public.trading_signals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  signal_key text NOT NULL UNIQUE CHECK (signal_key ~ '^[a-f0-9]{64}$'),
  analysis_run_id uuid NOT NULL REFERENCES public.market_analysis_runs(id) ON DELETE RESTRICT,
  symbol text NOT NULL CHECK (symbol ~ '^[A-Z0-9._-]{1,20}$'),
  asset_class text NOT NULL CHECK (asset_class IN ('crypto', 'commodity', 'forex', 'index', 'stock')),
  timeframe text NOT NULL CHECK (timeframe IN ('1m', '3m', '5m', '15m', '30m', '1h', '4h', '1d', '1w', '1M')),
  direction text NOT NULL CHECK (direction IN ('BUY', 'SELL')),
  status text NOT NULL CHECK (status IN ('detected', 'confirmed', 'active', 'invalidated', 'expired', 'outcome_recorded')),
  signal_time timestamptz NOT NULL,
  reference_price numeric NOT NULL CHECK (reference_price > 0),
  entry_level numeric CHECK (entry_level IS NULL OR entry_level > 0),
  invalidation_level numeric CHECK (invalidation_level IS NULL OR invalidation_level > 0),
  targets jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (octet_length(targets::text) <= 8192),
  expires_at timestamptz NOT NULL,
  confidence_score numeric NOT NULL CHECK (confidence_score BETWEEN 0 AND 1),
  confidence_label text NOT NULL DEFAULT 'confidence score' CHECK (confidence_label = 'confidence score'),
  strategy_version text NOT NULL,
  evidence jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (octet_length(evidence::text) <= 65536),
  contradictions jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (octet_length(contradictions::text) <= 32768),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS trading_signals_status_recent_idx
  ON public.trading_signals(status, signal_time DESC);
CREATE INDEX IF NOT EXISTS trading_signals_symbol_recent_idx
  ON public.trading_signals(symbol, timeframe, signal_time DESC);

CREATE TABLE IF NOT EXISTS public.signal_state_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  signal_id uuid NOT NULL REFERENCES public.trading_signals(id) ON DELETE RESTRICT,
  from_state text CHECK (from_state IS NULL OR from_state IN ('detected', 'confirmed', 'active', 'invalidated', 'expired', 'outcome_recorded')),
  to_state text NOT NULL CHECK (to_state IN ('detected', 'confirmed', 'active', 'invalidated', 'expired', 'outcome_recorded')),
  reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 1000),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  details jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (octet_length(details::text) <= 8192)
);
CREATE UNIQUE INDEX IF NOT EXISTS signal_state_history_once_per_state_idx
  ON public.signal_state_history(signal_id, to_state);
CREATE INDEX IF NOT EXISTS signal_state_history_signal_idx ON public.signal_state_history(signal_id, occurred_at);

CREATE TABLE IF NOT EXISTS public.signal_outcome_evaluations (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  signal_id uuid NOT NULL REFERENCES public.trading_signals(id) ON DELETE RESTRICT,
  observed_candle_time timestamptz NOT NULL,
  observed_price numeric NOT NULL CHECK (observed_price > 0),
  max_favourable_pct numeric NOT NULL,
  max_adverse_pct numeric NOT NULL,
  move_pct numeric NOT NULL,
  invalidation_reached boolean NOT NULL,
  target_reached boolean NOT NULL,
  completed boolean NOT NULL DEFAULT false,
  data_provider text NOT NULL,
  dataset_id text NOT NULL,
  evaluated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (signal_id, observed_candle_time)
);
CREATE INDEX IF NOT EXISTS signal_outcome_history_idx ON public.signal_outcome_evaluations(signal_id, observed_candle_time);

CREATE TABLE IF NOT EXISTS public.analysis_watermarks (
  symbol text NOT NULL CHECK (symbol ~ '^[A-Z0-9._-]{1,20}$'),
  timeframe text NOT NULL CHECK (timeframe IN ('1m', '3m', '5m', '15m', '30m', '1h', '4h', '1d', '1w', '1M')),
  last_candle_time timestamptz NOT NULL,
  last_run_id uuid NOT NULL REFERENCES public.market_analysis_runs(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(symbol, timeframe)
);

ALTER TABLE public.market_analysis_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trading_signals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.signal_state_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.signal_outcome_evaluations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.analysis_watermarks ENABLE ROW LEVEL SECURITY;

CREATE POLICY market_analysis_authenticated_read ON public.market_analysis_runs
  FOR SELECT TO authenticated USING (true);
CREATE POLICY trading_signals_authenticated_read ON public.trading_signals
  FOR SELECT TO authenticated USING (true);
CREATE POLICY signal_history_authenticated_read ON public.signal_state_history
  FOR SELECT TO authenticated USING (true);
CREATE POLICY signal_outcomes_authenticated_read ON public.signal_outcome_evaluations
  FOR SELECT TO authenticated USING (true);

REVOKE ALL ON public.market_analysis_runs, public.trading_signals, public.signal_state_history,
  public.signal_outcome_evaluations, public.analysis_watermarks FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.market_analysis_runs, public.trading_signals, public.signal_state_history,
  public.signal_outcome_evaluations TO authenticated;
GRANT ALL ON public.market_analysis_runs, public.trading_signals, public.signal_state_history,
  public.signal_outcome_evaluations, public.analysis_watermarks TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.signal_state_history_id_seq,
  public.signal_outcome_evaluations_id_seq TO service_role;

-- Remove direct client write grants while preserving all historic rows and owner-scoped reads.
DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'paper_accounts', 'paper_orders', 'paper_positions', 'paper_trades',
    'paper_sim_accounts', 'paper_autopilot', 'trade_plans', 'plan_events',
    'trade_journal', 'daily_reviews'
  ] LOOP
    IF to_regclass(format('public.%I', table_name)) IS NOT NULL THEN
      EXECUTE format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.%I FROM anon, authenticated', table_name);
    END IF;
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION public.set_paper_autopilot(boolean, text[]) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.verify_intelligence_schema()
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT jsonb_build_object(
    'ok', to_regclass('public.market_analysis_runs') IS NOT NULL
      AND to_regclass('public.trading_signals') IS NOT NULL
      AND to_regclass('public.signal_state_history') IS NOT NULL
      AND to_regclass('public.signal_outcome_evaluations') IS NOT NULL
      AND to_regclass('public.analysis_watermarks') IS NOT NULL
      AND to_regclass('public.backtest_runs') IS NOT NULL
      AND to_regclass('public.research_runs') IS NOT NULL,
    'missing', to_jsonb(array_remove(ARRAY[
      CASE WHEN to_regclass('public.market_analysis_runs') IS NULL THEN 'market_analysis_runs' END,
      CASE WHEN to_regclass('public.trading_signals') IS NULL THEN 'trading_signals' END,
      CASE WHEN to_regclass('public.signal_state_history') IS NULL THEN 'signal_state_history' END,
      CASE WHEN to_regclass('public.signal_outcome_evaluations') IS NULL THEN 'signal_outcome_evaluations' END,
      CASE WHEN to_regclass('public.analysis_watermarks') IS NULL THEN 'analysis_watermarks' END,
      CASE WHEN to_regclass('public.backtest_runs') IS NULL THEN 'backtest_runs' END,
      CASE WHEN to_regclass('public.research_runs') IS NULL THEN 'research_runs' END
    ], NULL))
  );
$$;
REVOKE ALL ON FUNCTION public.verify_intelligence_schema() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_intelligence_schema() TO service_role;

CREATE OR REPLACE FUNCTION public.advance_analysis_watermark(
  p_symbol text, p_timeframe text, p_candle_time timestamptz, p_run_id uuid
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE changed_count integer := 0;
BEGIN
  INSERT INTO public.analysis_watermarks AS current_watermark(symbol, timeframe, last_candle_time, last_run_id, updated_at)
  VALUES (p_symbol, p_timeframe, p_candle_time, p_run_id, now())
  ON CONFLICT (symbol, timeframe) DO UPDATE
    SET last_candle_time = EXCLUDED.last_candle_time,
        last_run_id = EXCLUDED.last_run_id,
        updated_at = now()
    WHERE current_watermark.last_candle_time < EXCLUDED.last_candle_time;
  GET DIAGNOSTICS changed_count = ROW_COUNT;
  RETURN changed_count > 0;
END;
$$;
REVOKE ALL ON FUNCTION public.advance_analysis_watermark(text, text, timestamptz, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.advance_analysis_watermark(text, text, timestamptz, uuid) TO service_role;
