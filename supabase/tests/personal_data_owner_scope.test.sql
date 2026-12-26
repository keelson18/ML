begin;

select plan(1);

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

select * from finish();

rollback;
