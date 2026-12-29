begin;
select plan(5);

select ok(
  exists (
    select 1
    from pg_constraint
    where conrelid = 'public.ml_prediction_observations'::regclass
      and conname = 'ml_prediction_observations_feature_schema_version_check'
      and position('ohlcv-regime-mtf-compact-v2' in pg_get_constraintdef(oid)) > 0
  ),
  'prediction observations accept the current regime-aware MTF feature schema'
);

select ok(
  exists (
    select 1
    from pg_constraint
    where conrelid = 'public.ml_prediction_observations'::regclass
      and conname = 'ml_prediction_observations_feature_snapshot_check'
      and position('ml_jsonb_object_key_count' in pg_get_constraintdef(oid)) > 0
      and position('50' in pg_get_constraintdef(oid)) > 0
  ),
  'feature snapshots support legacy and regime-aware vectors up to 50 keys'
);

select ok(to_regclass('public.ml_model_deployment_events') is not null, 'append-only model deployment history exists');

select ok(
  (select relrowsecurity from pg_class where oid = 'public.ml_model_deployment_events'::regclass),
  'model deployment history has row-level security enabled'
);

select ok(
  has_table_privilege('service_role', 'public.ml_model_deployment_events', 'SELECT,INSERT')
    and not has_table_privilege('authenticated', 'public.ml_model_deployment_events', 'SELECT'),
  'only the service role can read or append deployment history'
);

select * from finish();
rollback;
