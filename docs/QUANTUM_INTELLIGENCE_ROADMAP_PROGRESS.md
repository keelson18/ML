# Quantum Intelligence Roadmap Progress

## Branch

- Enhancement branch: `enhancement/quantum-intelligence-roadmap-2`
- Launch decisions:
  - Coverage: cryptocurrency, forex, commodities, indices and stocks
  - Public presentation: derived analytics and informational signals
  - Provider budget: no commercial budget; approved/free sources only
  - User model: subscription-based
  - Notifications: in-app and email
  - Strategy scope: existing 8-strategy registry
  - Hosting: managed Fastify and Supabase, moderate public volume

## Phase 0 - Baseline and risk review

### Files modified

- `src/components/pages/BacktestingCenter.tsx`

### Features completed

- Restored the backtest trade grid row model so completed trades render with plan rationale, side and MFE/MAE labels.
- Removed two baseline TypeScript/ESLint blockers found during the baseline review.

### Bugs fixed

- Fixed the undefined `row` reference in the backtest trade grid.
- Removed unused backtest closed-event type declarations.

### Tests executed

- Frontend typecheck: passed.
- Backend typecheck: passed.
- ESLint: passed.
- Production build: passed.
- Full Vitest suite: 110 test files passed, 675 tests passed.
- With a 15-second timeout for deterministic slow tests, focused slow tests passed 17/17.

### Database and configuration changes

- None.

### Remaining limitations

- Live provider coverage and deployed migration state remain unverified.
- The repository has known but separately documented provider and migration-risk areas.

### Security and licensing considerations

- No credentials or provider permissions were changed.
- Live or delayed data must not be presented as public data until provider display and redistribution rights are confirmed.

## Phase 1 - Unified market registry

### Files modified

- `src/lib/markets.ts`
- `src/lib/markets.test.ts`
- `backend/src/services/marketAvailability.ts`
- `backend/src/autonomy/market-intelligence.ts`

### Features completed

- Added canonical market universe and canonical market lookup helpers while preserving existing `MARKET_UNIVERSE` compatibility exports.
- Strengthened discovered Binance.US market validation to require USD spot, matching base/quote symbols, canonical identity and unique provider source symbols.
- Delisted discovered crypto instruments now leave the canonical universe.
- Provider availability records now synchronize with the canonical universe and are filtered to canonical symbols.
- Probe selection and market-intelligence scanning now derive instruments from the canonical universe.

### Bugs fixed

- Removed the static-only gap in availability and scanner instrument selection.
- Prevented mismapped, duplicate and invalid provider discoveries from entering the canonical registry.

### Tests executed

- Frontend typecheck: passed.
- Backend typecheck: passed.
- ESLint: passed.
- Production build: passed.
- Focused registry and availability suite: 32/32 tests passed.
- Full Vitest suite: 110 test files passed, 677 tests passed.

### Database and configuration changes

- None. Existing database records and migrations remain unchanged.

### Remaining limitations

- Static and discovered identity is unified in process memory, but a persisted registry and administrative registry lifecycle are not yet implemented.
- Dynamic discovery is currently provider-specific; generic discovery adapters are part of Phase 2.
- Available instruments still require successful provider probes; registry membership is not live availability.

### Security and licensing considerations

- Provider credentials remain server-side.
- Discovery accepts only provider-returned eligible symbols; no symbol or data source is fabricated.
- Public display rights, redistribution rights and provider licensing records remain unresolved and are release blockers.

## Phase 2 - Provider integrations and data quality

### Files created or modified

- `src/lib/providerLicensing.ts`
- `src/lib/providerLicensing.test.ts`
- `src/lib/providers/client.ts`
- `src/lib/providers/types.ts`
- `src/lib/providers/polling.test.ts`
- `src/lib/backend-api.ts`
- `src/components/Dashboard.tsx`
- `backend/src/services/market-data-status.ts`
- `backend/src/services/market-data-status.test.ts`
- `backend/src/services/marketDataService.ts`
- `backend/src/services/marketDataBudget.test.ts`
- `backend/src/services/binanceUsMarketData.ts`
- `backend/src/routes/market.ts`
- `backend/src/routes/admin-overview.ts`
- `docs/LIVEFEED.md`

### Features completed

- Added a fail-safe provider licensing register that explicitly marks every existing provider as terms-unverified for public display and redistribution.
- Exposed licensing records through authenticated administrator provider diagnostics.
- Added explicit market-data modes and provenance to candle responses.
- Added Binance.US provider 429 detection and backoff diagnostics alongside Massive and Twelve Data.
- Changed browser polling to fallback-at-30-seconds and stream reconciliation-at-five-minutes.
- Preserved stale-cache fallback with stale=true and existing signal/stale-data blocking.

### Bugs fixed

- Binance.US exchange discovery 429 responses are now normalized and recorded as provider errors instead of generic metadata failures.
- Dashboard status types now recognize explicit end-of-day and historical states in the shared response contract.

### Tests executed

- Frontend typecheck: passed.
- Backend typecheck: passed.
- ESLint: passed.
- Focused provider suite: 45/45 tests passed.
- Admin overview regression: 5/5 tests passed.
- Full Vitest suite: 111 test files passed, 681 tests passed.
- Production build: passed.

### Database and configuration changes

- None.
- No provider credentials or secrets were added or changed.

### Remaining limitations

- Provider display, redistribution and derived-analytics rights are unverified; the licensing register deliberately denies public permission until reviewed.
- No end-of-day-only provider adapter is currently integrated.
- Live provider smoke tests remain environment-dependent and require credentials/approved accounts.
- Request fallback is cache-first, not cross-provider fallback. Adding cross-provider fallback requires verified symbol mappings and licensing.

### Security and licensing considerations

- Provider keys remain server-only.
- Public candle responses expose only normalized provenance and no provider credentials.
- Binance.US, Massive and Twelve Data terms must be reviewed before public beta.
- Cached stale data is labelled stale and is not suitable for signal confirmation.

## Phase 3 - Signal-engine improvements

### Files created or modified

- `backend/src/engines/no-trade-reasons.ts`
- `backend/src/engines/decision-engine.ts`
- `backend/src/engines/decision-engine.test.ts`
- `backend/src/engines/market-context-engine.ts`
- `backend/src/engines/trend-intelligence.test.ts`
- `src/lib/trend.ts`

### Features completed

- Added explicit NO-TRADE reason codes, including missing and conflicting higher-timeframe context.
- Added per-timeframe aligned higher-timeframe trend summaries.
- Blocked BUY/SELL publication when completed higher-timeframe context is missing or opposed.
- Preserved heuristic confidence semantics and existing completed-candle gates.
- Added HTF timestamp and closed-candle alignment filtering.

### Bugs fixed

- Higher-timeframe trends no longer use later candles or an arbitrary first supplied timeframe.
- Higher-timeframe conflict now produces a deterministic reason and blocks action.

### Tests executed

- Frontend typecheck: passed.
- Backend typecheck: passed.
- ESLint: passed.
- Focused signal-engine suite: 30/30 tests passed.
- Full Vitest suite: 111 test files passed, 683 tests passed.
- Production build: passed.

### Database and configuration changes

- None.

### Remaining limitations

- Strategy-specific mandatory/optional HTF metadata is not yet complete for every registered strategy.
- Confidence remains heuristic and is not calibrated as a probability.
- Pattern and structure confirmation lifecycles still need stronger point-in-time validation.

### Security and licensing considerations

- No provider credentials or execution capability were added.
- Signals remain informational and are not broker instructions.

## Phase 4 - Signal lifecycle and performance

### Files created or modified

- `backend/src/services/signalLifecycle.ts`
- `backend/src/services/signalLifecycle.test.ts`
- `backend/src/services/signalPerformance.ts`
- `backend/src/services/signalPerformance.test.ts`
- `backend/src/services/signalOutcomeEvaluator.ts`
- `backend/src/services/marketIntelligencePersistence.ts`
- `backend/src/routes/signals.ts`
- `backend/src/routes/signals.test.ts`
- `supabase/migrations/20261218000000_signal_performance.sql`

### Features completed

- Added deterministic terminal outcome precedence: invalidation, then target, then horizon expiry.
- Added the `expired` terminal lifecycle state for horizon completion without target or invalidation.
- Persisted terminal reason as outcome metadata.
- Changed initial persisted directional signal status from active to detected, then confirmed and active through lifecycle history.
- Added authenticated performance summary API with symbol, timeframe, asset-class, strategy and date filters.
- Added overall and grouped performance metrics by asset class, timeframe and strategy.

### Bugs fixed

- Horizon expiry no longer automatically becomes `outcome_recorded` without distinguishing target and no-touch outcomes.
- Candles touching invalidation and target are now evaluated by a documented, testable precedence rule.
- Open signals are excluded from completed performance denominators.

### Tests executed

- Frontend typecheck: passed.
- Backend typecheck: passed.
- ESLint: passed.
- Focused lifecycle/performance suite: 9/9 tests passed.
- Full Vitest suite: 113 test files passed, 690 tests passed.
- Production build: passed.

### Database and configuration changes

- Added `20261218000000_signal_performance.sql`.
- Adds nullable `terminal_reason` to `signal_outcome_evaluations` with a constrained value set.
- Existing signal and outcome rows are preserved.

### Remaining limitations

- Performance is descriptive candle-exit performance, not broker fills or realized P&L.
- Fees, commissions and slippage are disclosed as not included.
- The endpoint is capped at 1000 signals and does not yet provide server-side paginated aggregation.
- Calendar-aware average time uses observed candle timestamps.

### Security and licensing

- Performance reads remain authenticated and rely on existing authenticated RLS policies.
- No broker execution or account balancing was added.

## Phase 5 - Public-user experience

### Files created or modified

- `backend/src/routes/personal-workspace.ts`
- `backend/src/routes/personal-workspace.test.ts`
- `backend/src/server.ts`
- `backend/src/services/marketIntelligencePersistence.ts`
- `src/api/workspace.ts`
- `src/api/workspace.test.ts`
- `src/api/notifications.ts`
- `src/components/pages/WatchlistsPage.tsx`
- `src/components/pages/SignalIntelligence.tsx`
- `src/lib/backend-api.ts`
- `supabase/migrations/20261218000001_public_workspaces.sql`

### Features completed

- Added authenticated Fastify APIs for user watchlists, preferences and in-app notifications.
- Validated watchlist symbols against canonical provider-supported registry entries.
- Added deduplicated 50-symbol watchlist limits.
- Added notification read endpoints.
- Routed frontend watchlist, preference and notification reads through authenticated backend APIs.
- Added watchlist-targeted market-alert notification creation for persisted BUY/SELL signals.
- Improved signal detail terminal-outcome and fee/slippage disclosure.

### Bugs fixed

- Notifications now use an application route for read state instead of direct browser Supabase mutation.
- Invalid or unsupported watchlist symbols are rejected server-side.
- Market-alert notification links point to the Signal Intelligence route.

### Tests executed

- Frontend typecheck: passed.
- Backend typecheck: passed.
- ESLint: passed.
- Migration version check: passed.
- Focused workspace tests: 6/6 tests passed.
- Full Vitest suite: 114 test files passed, 695 tests passed.
- Production build: passed.

### Database and configuration changes

- Added `20261218000001_public_workspaces.sql`.
- Adds watchlist cardinality and notification JSON shape checks where compatible with existing tables.
- Existing workspace and notification rows are preserved.

### Remaining limitations

- Email and Telegram delivery are not implemented.
- Browser push is not implemented.
- Watchlist quotes remain refresh-oriented and are not a persisted real-time feed.
- Quiet hours and notification delivery retries are not implemented.

### Security and licensing

- All workspace mutations require authentication.
- Watchlists and notifications remain owner-scoped through RLS.
- Provider keys remain server-only.
- Market alerts are informational and not broker instructions.

## Phase 6 - Production hardening and launch

### Files created or modified

- `.env.example`
- `supabase/migrations/20261218000001_public_workspaces.sql`
- `backend/src/routes/personal-workspace.ts`
- `backend/src/services/marketIntelligencePersistence.ts`
- `docs/PRODUCTION_READINESS_PHASE6.md`

### Features completed

- Added safe normalization for existing watchlists and notification preferences before constraints.
- Added route-specific user rate limits for preference and watchlist mutations.
- Added server-side notification persistence error handling.
- Completed an environment-variable documentation inventory.
- Added a production-readiness report with explicit blockers and prelaunch gates.

### Bugs fixed

- Environment documentation now includes missing Phase 6 configuration variables.
- Public-workspace migration constraints no longer assume existing rows already satisfy their shape.
- Notification persistence errors are no longer silently ignored.

### Tests executed

- Environment documentation check: passed.
- Migration version check: passed.
- Frontend typecheck: passed.
- Backend typecheck: passed.
- Full Vitest suite: 114 test files passed, 695 tests passed.
- Production build: passed.

### Database and configuration changes

- Normalizes existing watchlists to at most 50 distinct entries before constraints.
- Normalizes existing notification preferences to boolean keys.
- No migration has been applied to a hosted database.

### Remaining limitations

- Secret-shaped material exists in repository history and requires credential rotation and approved history cleanup.
- Hosted migration state and RLS behavior remain unverified.
- Live provider credentials and public licensing rights remain unverified.
- Controlled beta and disaster-recovery restoration have not been performed.

### Security and licensing considerations

- Provider credentials remain server-only.
- Public data display remains blocked until provider rights are confirmed.
- Broker execution remains excluded.

## Remaining release phase status

The repository is locally hardened but not production-authorized. The next action is an external deployment and owner-approved review of the database, credentials, providers and recovery procedures.
