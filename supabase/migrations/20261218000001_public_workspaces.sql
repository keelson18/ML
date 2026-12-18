-- Phase 5: server-validated public-user workspace limits.
-- Existing workspace tables and RLS policies are retained.

DO $$
BEGIN
  IF to_regclass('public.user_watchlists') IS NOT NULL THEN
    UPDATE public.user_watchlists
      SET symbols = (
        ARRAY(
          SELECT DISTINCT symbol
          FROM unnest(symbols) AS listed(symbol)
          LIMIT 50
        )
      )
      WHERE cardinality(symbols) > 50;
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conname = 'user_watchlists_symbols_limit_check'
        AND conrelid = 'public.user_watchlists'::regclass
    ) THEN
      ALTER TABLE public.user_watchlists
        ADD CONSTRAINT user_watchlists_symbols_limit_check
        CHECK (cardinality(symbols) <= 50);
    END IF;
  END IF;
END;
$$;

DO $$
BEGIN
  IF to_regclass('public.user_preferences') IS NOT NULL THEN
    UPDATE public.user_preferences
      SET notifications =
        jsonb_set(
          jsonb_set(
            COALESCE(notifications, '{}'::jsonb),
            '{marketAlerts}',
            CASE WHEN jsonb_typeof(notifications -> 'marketAlerts') = 'boolean'
              THEN notifications -> 'marketAlerts'
              ELSE 'true'::jsonb
            END
          ),
          '{news}',
          CASE WHEN jsonb_typeof(notifications -> 'news') = 'boolean'
            THEN notifications -> 'news'
            ELSE 'false'::jsonb
          END
        )
      WHERE jsonb_typeof(notifications) IS DISTINCT FROM 'object'
         OR jsonb_typeof(notifications -> 'marketAlerts') IS DISTINCT FROM 'boolean'
         OR jsonb_typeof(notifications -> 'news') IS DISTINCT FROM 'boolean';
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conname = 'user_preferences_notifications_shape_check'
        AND conrelid = 'public.user_preferences'::regclass
    ) THEN
      ALTER TABLE public.user_preferences
        ADD CONSTRAINT user_preferences_notifications_shape_check
        CHECK (
          jsonb_typeof(notifications) = 'object'
          AND jsonb_typeof(notifications -> 'marketAlerts') = 'boolean'
          AND jsonb_typeof(notifications -> 'news') = 'boolean'
        );
    END IF;
  END IF;
END;
$$;
