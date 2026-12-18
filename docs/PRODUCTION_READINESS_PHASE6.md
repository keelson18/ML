# Quantum Intelligence - Phase 6 Production Readiness

## Status

Production deployment is **not yet authorized**.

The repository passes local source/build/test checks, but hosted migration state,
provider live coverage and provider display/redistribution rights remain unverified.

## Verified locally

- Frontend and backend TypeScript checks.
- ESLint.
- Production frontend build.
- Unique migration-version check.
- Full Vitest suite.
- Environment-variable inventory.
- Secret hygiene check behavior.

## Release blockers

1. Provider terms and commercial/public-display permissions are unverified.
2. Hosted Supabase migration history and applied migration state are unverified.
3. Git history contains secret-shaped or Supabase local CLI state and must be cleaned/rotated by the repository owner.
4. Live provider smoke tests require approved credentials and account permissions.
5. Database RLS, cross-user isolation and migration upgrade behavior have not been exercised against a disposable hosted or local Supabase instance in this environment.

## Security controls present

- Server-side provider and Supabase privileged credentials.
- Fastify authentication and administrator guards.
- Helmet security headers.
- Production CORS origin validation.
- Per-route and general market API rate-limit configuration.
- WebSocket ticket, origin, connection, lifetime and subscription limits.
- Owner-scoped workspace RLS for preferences, watchlists and notifications.
- Repository secret-hygiene scanning for tracked files and Git history.

## Data and licensing controls present

- Canonical instrument registry.
- Provider mapping and source-symbol validation.
- Availability probes and stale-data blocking.
- Provider, dataset and data-version provenance.
- Live versus REST mode labels.
- Fail-safe licensing register that denies public permission until reviewed.

## Safe migration additions

- Existing watchlists over 50 symbols are reduced to 50 distinct entries before the cardinality constraint is applied.
- Existing legacy preference JSON is normalized with boolean defaults before the notification shape constraint is applied.
- Signal outcome terminal-reason and public-workspace constraints preserve existing rows.

## Required before public beta

1. Rotate all repository/CLI credentials that may have appeared in Git history.
2. Recreate a clean Git history only with the credential owners' approval and update every deployed credential.
3. Obtain provider plan and public-display permissions in writing.
4. Export and verify target Supabase migration history.
5. Backup target database and apply migrations in a reviewed forward-only sequence.
6. Run fresh-database and upgrade-database RLS/privilege tests.
7. Run provider fixture and live-smoke tests in a separately approved environment.
8. Verify monitoring, backup restore and incident rollback procedures.
9. Run controlled beta and record unresolved critical defects.
