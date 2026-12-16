-- Keep leases available for open-position management after autopilot is disabled.
CREATE OR REPLACE FUNCTION public.claim_paper_autopilot_lease(p_account_id uuid, p_owner_id uuid, p_lease_ms integer)
RETURNS TABLE(fencing_token bigint, expires_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_token bigint;
  v_expires timestamptz;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' OR p_account_id IS NULL OR p_owner_id IS NULL
    OR p_lease_ms NOT BETWEEN 10000 AND 300000 THEN
    RAISE EXCEPTION 'invalid paper-autopilot lease request' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.paper_autopilot WHERE account_id = p_account_id AND enabled
    UNION ALL
    SELECT 1 FROM public.paper_sim_accounts account
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(account.state->'positions') = 'array' THEN account.state->'positions' ELSE '[]'::jsonb END
      ) AS positions(value)
      WHERE account.account_id = p_account_id::text AND positions.value->>'status' = 'open'
  ) THEN
    RETURN;
  END IF;

  INSERT INTO public.paper_autopilot_leases(account_id, owner_id, fencing_token, expires_at)
    VALUES (p_account_id, p_owner_id, 1, clock_timestamp() + make_interval(secs => p_lease_ms / 1000.0))
    ON CONFLICT (account_id) DO NOTHING
    RETURNING paper_autopilot_leases.fencing_token, paper_autopilot_leases.expires_at INTO v_token, v_expires;
  IF NOT FOUND THEN
    UPDATE public.paper_autopilot_leases
      SET owner_id = p_owner_id, fencing_token = paper_autopilot_leases.fencing_token + 1,
          expires_at = clock_timestamp() + make_interval(secs => p_lease_ms / 1000.0), updated_at = clock_timestamp()
      WHERE account_id = p_account_id AND expires_at <= clock_timestamp()
      RETURNING paper_autopilot_leases.fencing_token, paper_autopilot_leases.expires_at INTO v_token, v_expires;
  END IF;
  IF v_token IS NOT NULL THEN RETURN QUERY SELECT v_token, v_expires; END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.verify_paper_schema()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  required_tables text[] := ARRAY[
    'paper_sim_accounts','decision_ledger','paper_fills','shadow_trades','paper_autopilot','autopilot_settings',
    'paper_ledger_verification_checkpoints','research_experiments','research_runs','research_results','research_approvals',
    'research_holdout_claims','strategy_promotions','research_collection_state','research_collection_candles',
    'ml_model_artifacts','paper_autopilot_leases'
  ];
  required_rpcs text[] := ARRAY[
    'record_paper_account_update','set_paper_autopilot','list_enabled_paper_autopilots','pause_paper_autopilot',
    'resume_paper_autopilot','touch_paper_autopilot_run','paper_ledger_health','paper_accounting_health',
    'admin_reverify_paper_ledger','admin_record_health_audit','admin_record_access_denial','verify_decision_ledger',
    'get_paper_autopilot_limits','record_research_run','approve_research_strategy','reject_overlapping_research_holdout',
    'validate_research_holdout_registration','append_research_collection_batch','claim_paper_autopilot_lease',
    'renew_paper_autopilot_lease','release_paper_autopilot_lease','verify_paper_schema'
  ];
  required_triggers text[] := ARRAY[
    'research_holdout_no_overlap','research_experiment_holdout_registration','research_collection_candles_immutable',
    'research_collection_candles_no_truncate','research_runs_immutable','research_results_immutable',
    'research_experiment_immutable_after_run','ml_model_artifacts_no_update_delete','ml_model_artifacts_no_truncate'
  ];
  missing text[] := ARRAY[]::text[];
  item text;
  target_table text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'service role required' USING ERRCODE = '42501'; END IF;
  FOREACH item IN ARRAY required_tables LOOP
    IF to_regclass('public.' || item) IS NULL THEN missing := array_append(missing, 'table:' || item); END IF;
  END LOOP;
  FOREACH item IN ARRAY required_rpcs LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = item) THEN
      missing := array_append(missing, 'rpc:' || item);
    END IF;
  END LOOP;
  FOREACH item IN ARRAY required_triggers LOOP
    target_table := CASE
      WHEN item = 'research_holdout_no_overlap' THEN 'research_holdout_claims'
      WHEN item IN ('research_experiment_holdout_registration','research_experiment_immutable_after_run') THEN 'research_experiments'
      WHEN item = 'research_runs_immutable' THEN 'research_runs'
      WHEN item = 'research_results_immutable' THEN 'research_results'
      WHEN item LIKE 'ml_model_artifacts_%' THEN 'ml_model_artifacts'
      ELSE 'research_collection_candles'
    END;
    IF NOT EXISTS (
      SELECT 1 FROM pg_trigger trigger_row
      WHERE trigger_row.tgname = item AND trigger_row.tgrelid = to_regclass('public.' || target_table)
        AND NOT trigger_row.tgisinternal
    ) THEN missing := array_append(missing, 'trigger:' || item); END IF;
  END LOOP;
  RETURN jsonb_build_object('ok', cardinality(missing) = 0, 'missing', missing);
END;
$$;

REVOKE ALL ON FUNCTION public.verify_paper_schema() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_paper_schema() TO service_role;
