-- Keep profile self-service edits separate from administrator role management.
-- Role changes must use the audited SECURITY DEFINER admin_change_user_role RPC.
DROP POLICY IF EXISTS "update_any_profile_admin" ON public.profiles;

REVOKE UPDATE ON public.profiles FROM PUBLIC, anon, authenticated;
GRANT UPDATE (display_name, avatar_url) ON public.profiles TO authenticated;
