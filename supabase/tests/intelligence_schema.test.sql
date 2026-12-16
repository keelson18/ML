BEGIN;
SELECT plan(5);

SELECT ok(to_regprocedure('public.verify_intelligence_schema()') IS NOT NULL,
  'intelligence schema verifier exists');
SELECT ok(has_function_privilege('service_role', 'public.verify_intelligence_schema()', 'EXECUTE'),
  'service role can execute the verifier');
SELECT ok(NOT has_function_privilege('anon', 'public.verify_intelligence_schema()', 'EXECUTE'),
  'anonymous users cannot execute the verifier');
SELECT ok(NOT has_function_privilege('authenticated', 'public.verify_intelligence_schema()', 'EXECUTE'),
  'authenticated users cannot execute the verifier');
SELECT ok((public.verify_intelligence_schema()->>'ok')::boolean,
  'verifier confirms the required intelligence and backtest tables');

SELECT * FROM finish();
ROLLBACK;
