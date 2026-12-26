# Database apply and verify

Back up `paper_sim_accounts` before applying the paper core migration. Compare the list below with `supabase_migrations.schema_migrations`; apply only pending versions, in this ascending order. Several old files are duplicate semantic migrations with distinct IDs; review [MIGRATIONS.md](MIGRATIONS.md) and production history before applying those candidates to an established project.

1. `20260721031100_create_trading_tables.sql`
2. `20260722000000_phase2_role_management.sql`
3. `20260723000000_prevent_profile_role_escalation.sql`
4. `20260809000000_quantuam_foundation.sql` through `20260809000006_profile_baseline_fields.sql` (ascending suffix)
5. `20260928000000_paper_sim_accounts.sql` through `20260928000002_paper_sim_account_versions.sql` (ascending suffix)
6. Remaining `20261001*` through `20261013*` files in ascending filename order, after resolving duplicate semantic migrations against production history.
7. `20261014000000_coach_daily_budget.sql`
8. `20261015000000_quantum_paper_core.sql`
9. `20261016000000_admin_health_checkpoints.sql`
10. `20261017000000_health_empty_and_uncheckpointed_ledger.sql`
11. `20261018000000_immutable_research_runs.sql`
12. `20261019000000_reject_overlapping_research_holdouts.sql`
13. `20261020000000_research_holdout_registration_window.sql`
14. `20261021000000_accumulate_research_holdout_candles.sql`
15. `20261022000000_paper_autopilot_manage_open_positions_when_disabled.sql`
16. `20261023000000_persist_ml_model_artifacts.sql`
17. `20261024000000_fenced_paper_autopilot_leases.sql`
18. `20261024000002_admin_ai_review_access.sql`
19. `20261024000003_market_coverage_tiers.sql`
20. `20261025000000_restore_research_collection_state.sql`
21. `20261026000000_ai_learning_journal.sql`
22. `20261027000000_fenced_paper_autopilot_lease_followup.sql`
23. `20261102000000_market_access_restrictions.sql`
24. `20261103000000_ai_research_backlog.sql`
25. `20261126000000_allow_expected_research_session_gaps.sql`
26. `20261127000000_backtest_run_jobs.sql`
27. `20261128000000_admin_access_without_mfa.sql`
28. `20261129000000_remove_mfa_denial_audit.sql`
29. `20261130000000_autonomous_market_intelligence.sql`
30. `20261219000000_ml_prediction_v2_artifacts.sql`
31. `20261225000000_ml_probability_calibration.sql`
32. `20261226000000_personal_notification_owner_scope.sql`
33. `20261226010000_owner_scope_private_trading_records.sql`
34. `20261226020000_profile_update_least_privilege.sql`

Backtesting requires `20261127000000_backtest_run_jobs.sql` to create the owner-scoped run and candle-cache tables and the queue/cancel/update RPCs. The backend's `verify_intelligence_schema` check is created by `20261130000000_autonomous_market_intelligence.sql` and requires `backtest_runs`; apply these migrations in version order, including any intervening versions that are still pending in the target database. Never reapply or skip versions based only on this list—compare with that database's migration history first.

When using the Supabase CLI, explicitly target the linked hosted project. `db push` targets the local database by default:

```text
supabase db push --remote --dry-run
```

Review the resolved remote project and pending migration versions before applying. Only after confirming they are the intended target and pending migrations, run `supabase db push --remote`. Omitting `--remote` or passing `--local` targets the local Supabase database at `127.0.0.1:54322`. This CLI target is separate from application `.env` settings; do not delete local database data to change it.

`20261102000000_market_access_restrictions.sql` replaces coverage tiers with explicit administrator restrictions. It copies only legacy `blocked` rows into `market_access_restrictions`, drops the obsolete paper-autopilot coverage trigger, and revokes the retired tier RPC. The legacy `market_coverage_overrides` table is intentionally retained; remove it only in a later migration after confirming no deployment still depends on it. Run `supabase/tests/market_access_restrictions.test.sql` (pgTAP) after applying.

The paper core, admin checkpoint, health, research governance, overlap protection, registration-window, immutable candle-collection, open-position management, ML artifact, fenced lease, admin review, market coverage, research-collection repair, learning journal, and lease follow-up migrations are `20261015000000_quantum_paper_core.sql`, `20261016000000_admin_health_checkpoints.sql`, `20261017000000_health_empty_and_uncheckpointed_ledger.sql`, `20261018000000_immutable_research_runs.sql`, `20261019000000_reject_overlapping_research_holdouts.sql`, `20261020000000_research_holdout_registration_window.sql`, `20261021000000_accumulate_research_holdout_candles.sql`, `20261022000000_paper_autopilot_manage_open_positions_when_disabled.sql`, `20261023000000_persist_ml_model_artifacts.sql`, `20261024000000_fenced_paper_autopilot_leases.sql`, `20261024000002_admin_ai_review_access.sql`, `20261024000003_market_coverage_tiers.sql`, `20261025000000_restore_research_collection_state.sql`, `20261026000000_ai_learning_journal.sql`, and `20261027000000_fenced_paper_autopilot_lease_followup.sql`, in that order after `20261014000000_coach_daily_budget.sql`. The filenames must have unique numeric versions; CI enforces this with `npm run check:migration-versions`.

The `20261219000000_ml_prediction_v2_artifacts.sql` migration extends immutable ML artifact metadata with the v2 class mapping, feature contract, calibration and approval-state fields. The later `20261225000000_ml_probability_calibration.sql` migration adds probability-temperature and calibration-loss evidence. Apply both in order after confirming each is pending in the target project's migration history.

The `20261225000000_ml_probability_calibration.sql` migration adds probability-temperature and calibration-loss evidence to immutable ML artifacts. Apply it after the ML v2 artifact migration and verify it is present in the target project's migration history before enabling the new Edge Function code. It does not approve models or enable trading; newly trained artifacts remain candidates/no-edge until a separate, cost-aware promotion process is implemented and verified.


The `20261226000000_personal_notification_owner_scope.sql` and `20261226010000_owner_scope_private_trading_records.sql` migrations remove administrator-role RLS bypasses from personal notifications and private trading-history tables. The `20261226020000_profile_update_least_privilege.sql` migration removes direct admin profile-update access and limits authenticated self-service updates to `display_name` and `avatar_url`; role changes remain on the audited `admin_change_user_role` RPC. The `supabase/tests/personal_data_owner_scope.test.sql` pgTAP check verifies owner-only RLS and least-privilege profile grants. Run it after all three migrations; this is a database test and is not executed by the frontend/backend Vitest workflow.

After applying, run `scripts/verify-schema.sql` in the SQL editor and confirm every required object is present, including the backtest tables and queue RPCs. Then request authenticated `/api/v1/me/health` (or admin `/api/v1/system/health`): `schema.ok` must be true and `schema.missing` empty. For a database-specific backtest failure, `schema.missing` should not include `backtest_runs`; check the authenticated backtest defaults endpoint and backend logs for any remaining provider or permission error. Plain `/health` only confirms the API process is running and does not report database schema. Confirm the Trader Desk displays a verified ledger hash chain and reconciled account. Keep new entries disabled until both checks pass.

The `20261022000000_paper_autopilot_manage_open_positions_when_disabled.sql` migration changes only the worker-list RPC and does not alter account or ledger rows. Do not roll it back while any disabled account has an open position, because the older function would stop scheduling management for that risk. If a code rollback is required, first keep the management-capable worker deployed or safely re-enable all affected accounts; restore the old RPC behavior only with a new forward migration after verifying that no disabled account has an open position. Never delete or reset paper account/ledger data to roll back this function change.

If `verify_paper_schema()` or `verify_intelligence_schema()` exists in SQL but the API reports it missing, refresh PostgREST's schema cache with `NOTIFY pgrst, 'reload schema';` in the SQL editor and restart the backend. If the API still reports it missing, confirm its `SUPABASE_URL` and preferred `SUPABASE_SECRET_KEY` (or legacy `SUPABASE_SERVICE_ROLE_KEY`) target the same project whose migration history you checked. The legacy variable must contain a JWT with role `service_role`; a publishable/anon key cannot execute the privileged schema check.

The repository's earlier `20261003000000_user_owned_paper_sim_accounts.sql` (and its duplicate-ID copy) granted `authenticated` `INSERT` and `UPDATE` on `paper_sim_accounts`. The `20261015000000_quantum_paper_core.sql` migration revokes those direct writes; account mutations should use `record_paper_account_update`. In the SQL editor, verify current table grants and migration history before concluding the old grants were active in production:

```sql
select grantee, privilege_type
from information_schema.role_table_grants
where table_schema = 'public' and table_name = 'paper_sim_accounts'
order by grantee, privilege_type;

select version
from supabase_migrations.schema_migrations
where version in ('20261003000000', '20261003030312', '20261015000000')
order by version;
```

If either historical write-grant migration was applied before the paper-core revocation, authenticated users had a direct-write path around the append-only ledger/version RPC. Treat that as an integrity hole closed by the paper-core migration; current production grants still require the query above.

The schema check covers the paper tables plus `research_experiments`, immutable research runs/results, holdout claims, promotions, research collection state/candles, the collection append RPC, and immutability/registration/overlap triggers. Collection writes are service-only, per experiment, append-only, and bounded to 20,000 candles. The initial 15m/1h/4h/1d baseline must be stored before the fixed holdout begins; subsequent calls append newly closed candles and reject changed candles or missed 24/7 crypto bars. The local-only PostgreSQL concurrency runner has been removed; use the project's authorized Supabase migration workflow for hosted database changes and do not point disposable tests at production. The SQL pgTAP test status is recorded with each verification run.
