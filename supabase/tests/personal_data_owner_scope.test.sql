begin;

select plan(4);

select ok(
  not exists (
    select 1
    from pg_policies
    where schemaname = 'public'
      and tablename = any (array[
        'user_preferences',
        'user_watchlists',
        'price_alerts',
        'in_app_notifications',
        'paper_sim_accounts',
        'trade_plans',
        'plan_events',
        'paper_orders',
        'trade_journal',
        'daily_reviews',
        'decision_ledger',
        'paper_fills',
        'shadow_trades',
        'paper_autopilot'
      ])
      and coalesce(qual, '') ilike '%is_current_user_admin%'
  ),
  'personal settings, notifications and trading account records have no administrator RLS bypass'
);

select ok(
  not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'profiles'
      and policyname = 'update_any_profile_admin'
  ),
  'administrators do not have a direct cross-user profile update policy'
);

select ok(
  not has_table_privilege('authenticated', 'public.profiles', 'UPDATE'),
  'authenticated users do not have table-wide profile update permission'
);

select ok(
  has_column_privilege('authenticated', 'public.profiles', 'display_name', 'UPDATE')
    and has_column_privilege('authenticated', 'public.profiles', 'avatar_url', 'UPDATE')
    and not has_column_privilege('authenticated', 'public.profiles', 'role', 'UPDATE'),
  'users can edit only their display name and avatar; role changes require the audited RPC'
);

select * from finish();

rollback;
