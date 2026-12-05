# Autonomous Trading Intelligence Architecture Audit

## Revision inspected

- Local checkout: `c17f933e81a84abbb19ab233a7d134e5d25283a6` (`removed mfa`).
- The GitHub page identifies the public `main` branch but did not expose its latest commit in the available page snapshot. A remote `git ls-remote` check was interrupted, so the remote tip is **not verified**. No pull or reset was performed because the working tree already contains earlier user work.

## Current checkout recheck (2026-12-05)

The current implementation task was inspected on clean local `main` at `6e6169a`, matching locally recorded `origin/main`; network fetch could not write `.git/FETCH_HEAD`. The older architecture findings below describe earlier commits. In the current code, the chart candle snapshot is now posted to the authenticated decision route and analyzed without a second provider fetch, command-center recommendations are backend-only, and engine decisions include a structured trace. See `MARKET_AND_STRATEGY_INTELLIGENCE_IMPLEMENTATION_REPORT.md` for the current limitations and checks.

## Existing architecture

- React, TypeScript, Vite and Tailwind provide the client. `Dashboard.tsx` owns market selection and fetch state; `Sidebar.tsx` and `src/lib/routes.ts` provide tab navigation. `PriceChart.tsx` and `MultiTimeframeTerminal.tsx` use Lightweight Charts.
- Fastify routes call provider, market-data, decision, research, backtest and trader services. Supabase PostgreSQL is the persistent store, Supabase Auth provides JWTs, and policies are defined in SQL migrations. Provider credentials remain server-side.
- `src/lib/markets.ts` is the canonical instrument registry and includes crypto, commodities, FX, indices and equities. Provider support and operational availability are separate checks; registry membership alone does not prove a provider is live.
- Market candle reads are authenticated through the backend provider layer. `/api/v1/decisions/analyze` analyzes verified closed candles on demand, caches per user/instrument/timeframe/candle, returns an auditable decision, and appends an AI-learning journal event. It does not currently create a persisted, lifecycle-managed market signal.
- `backend/src/engines/` contains modular market data quality, structure, indicator, liquidity, pattern, regime, strategy, risk, portfolio, contradiction, confidence and decision engines. The decision path now has staged BUY/SELL/WATCH/NO_TRADE output and confidence percentage presentation.

## Paper-trading implementation and dependencies

- `TraderDesk.tsx` and `PortfolioPage.tsx` expose paper balances, open positions, trade history, plans and autopilot controls. `Dashboard.tsx`, `Sidebar.tsx` and `src/lib/routes.ts` expose both pages.
- `/api/v1/paper/*`, `/api/v1/trader/*` and `/api/v1/positions` are backed by `paperRoutes`, `positionRoutes` and `traderRoutes`. The trader route also contains reusable market-readiness and plan-analysis logic, so it should not be deleted wholesale without extracting any retained research capability.
- `paperTradingService.ts`, `paperAutopilotScheduler`, `AutonomousPipeline`, `trader/executor.ts`, `trader/manager.ts`, `trader/decision-ledger.ts`, and their SQL RPCs implement simulated account state, plan triggers, fills, positions, closures, reviews, and account leases. `server.ts` starts the paper scheduler when the old paper schema check succeeds.
- The decision service currently obtains an account and marks positions to market to construct account risk context. This means the otherwise informational analysis path still depends on paper account state and must be decoupled before paper tables can stop being a runtime prerequisite.
- Historical paper records are protected by foreign keys/RLS and migrations, including `paper_accounts`, `paper_orders`, `paper_positions`, `paper_trades`, `paper_sim_accounts`, plan journals and autopilot leases. No destructive table or record removal is justified. Existing ledger verification remains useful for audit/export during retirement.

## Signals, monitoring, research and backtesting

- Existing signals are generated from strategy and pattern analysis in the browser, while the canonical backend decision is separately fetched on demand. No persisted global signal identity, state-transition history, signal outcome evaluator, or analysis watermark was found in the inspected schema.
- `backend/src/autonomy/scheduler.ts` and `pipeline.ts` are candle-scheduled, but their roles are coupled to paper plan creation, executor and position management. They are not a safe market-intelligence scheduler to reuse unchanged.
- AI Learning uses persistent knowledge, research experiment/run/result and journal tables. Current UI copy states that collection advances when a research endpoint is invoked and that no always-on learning scheduler is configured. Research is not yet autonomous.
- Backtesting has an application-level API, persisted run/job state and a worker-thread runner with leases, progress, cancellation and timeout behavior. Keep it as research infrastructure; do not couple it to simulated account execution or replace its engine in this transformation.
- Current markets have a provider registry and availability probe. Actual live coverage depends on deployment credentials, provider limits, and successful probes. No static list can honestly be presented as monitored coverage.

## Security and authorization constraints

- Keep Fastify authentication and admin guards, user-scoped Supabase clients, server-only service credentials, rate limits, input schemas, and existing RLS policies.
- New global signal/analysis records should be server-written and authenticated-readable; users must not be allowed to forge or mutate production signals. Research controls and knowledge promotion remain administrator-authorized and auditable.
- Historical paper records remain owner-scoped for reads. Retiring the UI must not weaken existing data-access policies or make account records public.
- AI-generated hypotheses and content remain inert data. They must never become executable code or silently change production strategies, thresholds, or risk rules.

## Reuse, redesign and retirement

- Reuse: the canonical instrument registry, provider adapters, availability probes, closed-candle/freshness validators, analytical engines, decision evidence, Lightweight Charts, backtest job worker, research persistence, AI-learning journal, authentication, admin controls and Supabase RLS.
- Redesign: Dashboard and AI Analysis into signal-first views; AI Learning into a persisted research/validation workspace; health into monitoring/worker/provider status; decision context to be independent of accounts; scheduler into bounded event/candle-driven analysis and outcome evaluation.
- Retire from normal product use: Trader Desk, paper Portfolio, paper account/order write APIs, plan-trigger executor, position manager, and auto-start paper autopilot. Preserve code and records while references are audited; remove dead modules only after migrations and exports are verified.

## Database and implementation sequence

1. Stop exposing and starting paper execution, while retaining historic tables and read/audit retention.
2. Decouple decisions from simulated account state and keep analysis evidence/data provenance intact.
3. Add server-owned analysis-run, signal lifecycle, transition, outcome and watermark storage with immutable history, unique idempotency keys and RLS.
4. Add a bounded market-monitoring worker using only verified provider coverage and newly completed candles; persist truthful health, errors and watermarks.
5. Add signal outcome evaluation from genuine subsequent market candles without accounts, positions, orders, fills or balances.
6. Connect research discovery to existing persisted experiment/backtest workers; add approval/version/rollback operations for validated knowledge rather than autonomous production-code mutation.
7. Redesign user/admin pages around signals, research and operational evidence. Verify auth/RLS and regressions before any physical deletion or data migration.

No database migration has been applied to a deployment by this audit. Any new schema must be reviewed, applied through the existing migration process, and checked against the production migration ledger.

## Implementation status in this checkout

- The public app navigation now exposes Signal Intelligence in place of Trader Desk and Portfolio. Paper/trader/position endpoints are unregistered and return `410 Gone`; the legacy paper admin overview is no longer registered; the paper scheduler is not started. Legacy implementation files and all historical database rows are retained for audit and are not reachable through those retired routes.
- Decision analysis no longer loads simulated accounts or positions. It marks its context analysis-only and does not construct a phantom position for risk evaluation. Existing decision/contradiction/data-quality checks remain in the engine.
- Added `market_analysis_runs`, `trading_signals`, append-only lifecycle history, outcome observations, and watermarks in `20261130000000_autonomous_market_intelligence.sql`. RLS grants authenticated read only; server service role writes. Existing paper tables are preserved and client write grants are revoked by the migration.
- Added a bounded market-intelligence scheduler. It iterates active adapter-supported instruments, requires provider probe verification and fresh closed candles, persists idempotent analyses and directional signals, and evaluates subsequent closed-candle movement with provenance. It does not create accounts, simulated orders, fills, or live execution.
- Added authenticated, read-only signal list/detail APIs and a Signal Intelligence page. Health/admin summaries display worker diagnostics. Environment variables and operations are documented in `.env.example`, `docs/OPERATIONS_RUNBOOK.md`, and `docs/VERIFICATION.md`.
- On-demand decision requests can use the server-side ML prediction endpoint and lineage checks. The autonomous scheduler currently does not fetch ML predictions.
- Still incomplete: autonomous research discovery/experimentation, outcome aggregation/calibration, knowledge promotion and rollback, production deployment migration/RLS verification, provider coverage verification, and end-to-end runtime/screenshot evidence. Outcome observations are descriptive candle excursions, not simulated fills or realized returns.
- Current local checkout was not synchronized to a verified remote tip. Existing dirty work from prior tasks was preserved; no commit was created to avoid mixing this implementation with that pre-existing work.
