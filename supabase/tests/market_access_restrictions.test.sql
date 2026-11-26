begin;
select plan(10);

insert into auth.users (id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data)
values ('e0f36c22-1ae9-48d1-8ae7-3bf8f9be8010', 'authenticated', 'authenticated', 'market-admin@example.invalid', '', now(),
  '{"provider":"email","providers":["email"]}', '{}')
on conflict (id) do nothing;
insert into public.profiles (id, role) values ('e0f36c22-1ae9-48d1-8ae7-3bf8f9be8010', 'admin')
on conflict (id) do update set role = excluded.role;

select ok(not has_table_privilege('authenticated', 'public.market_access_restrictions', 'SELECT'),
  'authenticated users cannot read raw access restrictions');
select ok(has_table_privilege('service_role', 'public.market_access_restrictions', 'SELECT'),
  'backend service can read access restrictions');
select ok(has_function_privilege('authenticated', 'public.admin_set_market_access_restriction(text,boolean,text)', 'EXECUTE'),
  'authenticated sessions reach the guarded restriction function');

select set_config('request.jwt.claims', '{"sub":"e0f36c22-1ae9-48d1-8ae7-3bf8f9be8010","role":"authenticated","aal":"aal1"}', true);
select lives_ok($$select public.admin_set_market_access_restriction('XRPUSD', true, 'operator restriction')$$,
  'admin can restrict an active instrument at AAL1');
select ok((select blocked from public.market_access_restrictions where symbol = 'XRPUSD'),
  'restriction is persisted');
select is((select count(*)::integer from public.admin_audit_events where actor_id = 'e0f36c22-1ae9-48d1-8ae7-3bf8f9be8010' and action = 'market.access_restriction.updated'),
  1, 'restriction changes are audited');
select lives_ok($$select public.admin_set_market_access_restriction('XRPUSD', false, 'restored')$$,
  'admin can restore an instrument at AAL1');
select lives_ok($$select public.update_autopilot_settings(3, 5)$$,
  'admin can update autopilot caps at AAL1');
select is((select max_symbols_global from public.autopilot_settings where singleton), 5,
  'admin autopilot caps are persisted');
select lives_ok($$select public.admin_record_health_audit('paper_ledger.full_reverify_failed', 'Full ledger verification failed.', null)$$,
  'admin health failures can be audited at AAL1');

select * from finish();
rollback;
