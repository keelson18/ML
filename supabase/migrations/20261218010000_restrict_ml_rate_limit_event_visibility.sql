-- Rate-limit buckets are operational security metadata, not user-facing data.
-- Keep the table inaccessible to ordinary authenticated users; administrators may
-- inspect it for abuse investigations. The service-role ML limiter remains unchanged.
DROP POLICY IF EXISTS "authenticated_read_ml_rate_limits" ON public.ml_rate_limit_events;
DROP POLICY IF EXISTS "admins_read_ml_rate_limits" ON public.ml_rate_limit_events;

CREATE POLICY "admins_read_ml_rate_limits"
ON public.ml_rate_limit_events
FOR SELECT
TO authenticated
USING (public.is_current_user_admin());
