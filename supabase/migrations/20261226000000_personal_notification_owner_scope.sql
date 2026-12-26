-- Personal notification reads must remain owner-scoped even for administrator accounts.
-- Administrative access to the notification table is not needed by the personal workspace API.
DROP POLICY IF EXISTS "in_app_notifications_admin_read" ON public.in_app_notifications;
