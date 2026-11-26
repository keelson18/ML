-- Admin authorization remains role-based; these current admin RPCs no longer require AAL2.
CREATE OR REPLACE FUNCTION public.update_autopilot_settings(p_user integer, p_global integer)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_current_user_admin() THEN
    RAISE EXCEPTION 'admin access required' USING errcode = '42501';
  END IF;
  IF p_user < 1 OR p_global < 1 THEN RAISE EXCEPTION 'caps must be positive'; END IF;
  UPDATE public.autopilot_settings SET max_symbols_per_user = p_user, max_symbols_global = p_global, updated_at = now() WHERE singleton;
  INSERT INTO public.admin_audit_events(actor_id, action, details)
  VALUES (auth.uid(), 'autopilot.settings.updated', jsonb_build_object('maxSymbolsPerUser', p_user, 'maxSymbolsGlobal', p_global));
END; $$;

-- Market restrictions still validate active symbols, reasons, admin role, and audit every change.
CREATE OR REPLACE FUNCTION public.admin_set_market_access_restriction(
  p_symbol text,
  p_blocked boolean,
  p_reason text
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth
AS $$
DECLARE
  v_actor uuid := auth.uid();
BEGIN
  IF v_actor IS NULL OR NOT public.is_current_user_admin() THEN
    RAISE EXCEPTION 'Admin access required.' USING errcode = '42501';
  END IF;
  IF p_symbol IS NULL OR p_reason IS NULL OR length(trim(p_reason)) NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION 'Invalid market restriction.' USING errcode = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.market_universe WHERE symbol = p_symbol AND is_active) THEN
    RAISE EXCEPTION 'Unknown instrument.' USING errcode = '22023';
  END IF;
  IF p_blocked THEN
    INSERT INTO public.market_access_restrictions (symbol, blocked, reason, updated_by, updated_at)
    VALUES (p_symbol, true, trim(p_reason), v_actor, now())
    ON CONFLICT (symbol) DO UPDATE SET blocked = true, reason = excluded.reason,
      updated_by = excluded.updated_by, updated_at = excluded.updated_at;
  ELSE
    DELETE FROM public.market_access_restrictions WHERE symbol = p_symbol;
  END IF;
  INSERT INTO public.admin_audit_events(actor_id, action, details)
    VALUES (v_actor, 'market.access_restriction.updated',
      jsonb_build_object('symbol', p_symbol, 'blocked', p_blocked, 'reason', trim(p_reason)));
END;
$$;
REVOKE ALL ON FUNCTION public.admin_set_market_access_restriction(text, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_set_market_access_restriction(text, boolean, text) TO authenticated;

-- Health audit entries remain admin-only and require a fixed sanitized failure reason.
CREATE OR REPLACE FUNCTION public.admin_record_health_audit(p_action text, p_reason text, p_checked_accounts bigint DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth AS $$
DECLARE
  v_actor uuid := auth.uid();
BEGIN
  IF v_actor IS NULL OR NOT public.is_current_user_admin() THEN
    RAISE EXCEPTION 'Admin access required.' USING errcode = '42501';
  END IF;
  IF p_action IS DISTINCT FROM 'paper_ledger.full_reverify_failed' OR p_reason IS DISTINCT FROM 'Full ledger verification failed.' THEN
    RAISE EXCEPTION 'Admin health audit action rejected.' USING errcode = '42501';
  END IF;
  INSERT INTO public.admin_audit_events(actor_id, action, details)
    VALUES (v_actor, p_action, jsonb_build_object('reason', p_reason, 'checkedAccounts', p_checked_accounts));
END; $$;
REVOKE ALL ON FUNCTION public.admin_record_health_audit(text, text, bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_record_health_audit(text, text, bigint) TO authenticated;
