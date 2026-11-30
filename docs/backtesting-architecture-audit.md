# Backtesting architecture audit

Audit date: 2026-11-27

## Initial repository findings

The platform already runs backtests as queued jobs. `backtest_runs` stores owner scoped requests and terminal results in Supabase/PostgreSQL; `claim_backtest_run` uses a fenced worker lease; the runner executes CPU work in a worker thread, renews leases, polls cancellation, and does not write a successful result after cancellation. Historical data is fetched through the existing Massive and Twelve Data adapters, validated against the configured canonical market, session filtered, hashed, and cached with user ownership. The CSV source validates bounded uploads, explicit timezone and quote side, alignment, and OHLCV before replay.

The current replay is custom and coupled to the paper planner, order executor, risk gate, and position manager. It handles closed bars, progress and cancellation, position sizing, fees and slippage, stop management and partial exit legs. It is presently limited to the trend-pullback strategy, a 15 minute execution timeframe, and its configured higher timeframes. The browser also contains an older lightweight `src/lib/backtest/engine.ts`; it is separate from the production job runner and should not be treated as an authoritative result source. Report, robustness and walk-forward helpers already exist in the Backtesting Centre.

Existing market data adapters cover configured products across crypto, commodities, forex, indices and stocks, subject to actual provider coverage and credentials. Unsupported products fail instead of receiving generated candles. PostgreSQL is already the application store; the existing candle cache is user scoped. No SQLite store is required for current application behavior.

The backtest API previously used authentication only. This audit changes all backtest endpoints to the platform's highest configured role, `admin`, using the server-side `requireAdmin` guard. The application defines only `user` and `admin`; there is no distinct `super_admin` role or policy. The database remains owner scoped for reads, while service-role RPCs queue and execute jobs after the API role check.

## BacktestJS verification

Inspected the installed `@backtest/framework@1.1.18` metadata, CommonJS output, ESM declarations, README and Prisma schema/package contents. License is Apache-2.0 and its package declares Node `>=20.0.0`, compatible with this repository's `>=20.19` requirement. The package metadata points `main` and `typings` to `dist/main` and provides no `exports` map. It exports `runStrategy`, historical download/import/export helpers, result and strategy storage helpers, and statistics parsing. Its README describes Binance candle download, CSV import/export, indicators via its dependency, and Prisma backed SQLite persistence. The separate official `command-line` repository is a CLI around that framework and its SQLite database; the BacktestJS organization currently lists framework, command-line, and quick-start repositories, not an embeddable React results application.

An ESM import probe from the backend fails during module initialization with `@prisma/client did not initialize yet. Please run "prisma generate" and try to import it again.` The framework's checked-in generated ESM files do not change the package entrypoint: Node resolves its CommonJS `dist/main`, which eagerly imports Prisma-backed historical data helpers. This is the demonstrated import blocker. The literal text `Import .them not a function` does not appear in the repository; if that text refers to a different error than the failed import, its original stack trace is not available here.

The framework cannot safely serve as the production engine in its current integration shape:

- Its public strategy interface is called with stored dataset names and named filesystem strategies, not the platform's immutable in-memory dataset and paper planner contract.
- Its runner obtains strategy and candle metadata from its own Prisma database and its output does not establish parity for this platform's risk sizing, trailing stop, partial exits, session handling or cancellation contract.
- Its Binance downloader retries a failed symbol lookup with `${symbol}USDT`. That behavior is unsafe for canonical `BTCUSD` and `ETHUSD`; no downloader from this package may populate platform USD datasets.
- Its SQLite schema duplicates strategy, candle and result records already owned by PostgreSQL and does not provide this application's user ownership model.
- The CLI is a separate terminal application. The official organization listing does not expose a browser UI component that can be embedded into this React application.

Therefore the dependency is not wired into runtime code. It may still be useful as a separately isolated experiment after generated-Prisma/database setup, but it must not receive canonical platform instruments or user data. The existing Massive/Twelve Data provider-neutral interface remains the downloader integration point. Existing app indicators and result UI remain authoritative.

## Engine integration decision

Do not replace the current replay based only on API overlap. BacktestJS does not currently demonstrate the required platform contract or result parity, and no identical-dataset differential run has been established. The current replay remains production because replacing it with an unverified engine would risk changing execution semantics. The browser-only legacy engine is not used by the queued backend path and should be retired only after confirming all consumers and preserving its callers.

Before a replacement is accepted, put a narrow `BacktestEngine` adapter around the worker's input/output contract and prove on identical validated datasets: trade count, entry/exit timestamps and prices, quantities, costs, partial exits, realized and unrealized PnL, equity, drawdown, win rate, profit factor, expectancy and open positions. The adapter must declare unsupported capabilities rather than silently approximate them. This is a required follow-up; no parity claim is made by this audit.

## Storage, lineage and safety

Supabase/PostgreSQL remains authoritative for queued runs, saved results, cancellation state and the user-scoped candle cache. Provider response data is fetched by configured adapters; the backtest cache is keyed by user, provider, source instrument, timeframe, content hash and timestamp. The result includes provider/source symbol, data hash, range, coverage and code revision. BacktestJS SQLite is not introduced, so no second database synchronization or backup lifecycle is created.

Canonical symbols and source symbols are separate in the existing market registry and data identity. BTCUSD must be fetched only through a configured provider mapping whose quote currency is USD. No USDT conversion is implemented. CSV import requires an exact configured canonical instrument and does not translate symbols. If a provider cannot produce the configured instrument, the backtest fails unavailable.

The API endpoints now require the existing `admin` role. Result reads still use the caller's bearer-scoped client and PostgreSQL row-level security. Queue claims, updates and cancellation run through restricted service-role functions, with owner ids passed from authenticated server context. There is no broker order path in this backtest system.

## Remaining work and acceptance gaps

- Add a distinct `super_admin` role only if that is intended to differ from the platform's current `admin` role; the present schema and UI support only `user` and `admin`.
- Build and validate an engine adapter plus reproducible old/new differential fixtures before changing the production replay.
- Expand strategy, timeframe and multi-symbol execution only with explicit data and engine capability support.
- Add durable dataset metadata/version records and incremental gap repair if those are needed beyond the current bounded cache and provider data service.
- Add UI dataset import/download management; the current Backtesting Centre focuses on queued runs and results.
- Verify the full regression suite and database policies against an applied Supabase instance before claiming end-to-end deployment readiness.

## Running the current queue-backed backtester

1. Apply the repository's Supabase migrations, including `supabase/migrations/20261127000000_backtest_run_jobs.sql`.
2. Configure the backend's Supabase server key and the provider credentials required for the selected canonical instrument. The browser must use its normal authenticated Supabase session; do not put server credentials in Vite variables.
3. Run `npm run dev` from the repository root. The readiness-aware launcher starts the API, including its backtest queue worker, and the Vite frontend.
4. Sign in with an account whose profile role is `admin`, open Backtesting, select an instrument for which the configured provider has historical coverage, and submit a bounded date range. A failed provider lookup is reported unavailable; the job does not substitute a USDT pair.

This operates the existing queue-backed implementation; it does not enable BacktestJS or imply that the outstanding engine migration has been completed.

## Validation performed

- BacktestJS import probe: reproduced the Prisma initialization failure before exports load.
- Tests: 623 passed across 99 files on the full suite. Focused server and backtest route tests also passed after the admin guard change.
- Backend typecheck: passed after pinning backend type resolution to the root Node type definitions. This avoids the old nested Node type package pulled into the attempted framework install.
- Frontend typecheck: passed after correcting the existing bot-status API/client union mismatch.
- Production frontend build: passed.
- `git diff --check`: passed.
- ESLint: passed after cleaning up two unused declarations.
- Secret scan: could not pass. The repository checker found secret-shaped content in reachable Git history, including historical Supabase local state and credential-shaped values. No values are copied into this document. History was not rewritten as part of this change.

No applied Supabase instance was available for a live RLS or recovery test. No old/new engine parity test was run because BacktestJS is not a compatible candidate in its current package form. These are open acceptance items, not claimed completions.
