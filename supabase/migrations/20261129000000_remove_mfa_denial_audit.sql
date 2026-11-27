-- The application no longer has an MFA challenge flow. Keep admin denial auditing
-- limited to role-based access denials and reject retired MFA denial events.
CREATE OR REPLACE FUNCTION public.admin_record_access_denial(p_actor_id uuid, p_action text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' OR p_action IS DISTINCT FROM 'admin.access_denied'
    OR NOT EXISTS (SELECT 1 FROM auth.users WHERE id = p_actor_id) THEN
    RAISE EXCEPTION 'Admin denial audit rejected.' USING errcode = '42501';
  END IF;
  INSERT INTO public.admin_audit_events(actor_id, action, details)
    VALUES (p_actor_id, p_action, '{}'::jsonb);
END; $$;
REVOKE ALL ON FUNCTION public.admin_record_access_denial(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_record_access_denial(uuid, text) TO service_role;
