# Market intelligence operations runbook

## Product boundary

The application generates informational market analysis and signals. It does not create simulated accounts, orders, positions, fills, or execute brokerage trades. Legacy paper records remain in the database for audit and retention; paper/trader HTTP routes return `410 Gone` and the paper scheduler is not started.

## Configure monitoring

1. Keep provider API keys and Supabase server credentials in the backend environment only. Never put privileged values in `VITE_` variables.
2. Back up the target database and apply pending migrations through the established process in `docs/DB_APPLY.md` and `docs/MIGRATIONS.md`. Do not reset or replay an existing database.
3. Configure `MARKET_INTELLIGENCE_ENABLED=true` (default), `MARKET_INTELLIGENCE_CONCURRENCY` (1–16), `MARKET_INTELLIGENCE_POLL_MS` (10,000–3,600,000), and `MARKET_INTELLIGENCE_TIMEFRAMES` (supported closed-candle frames: `5m,15m,1h,4h,1d,1w`).
4. Set provider credentials for the actual market set. Monitoring includes only active instruments supported by an adapter and successfully probe-verified. A symbol's presence in the registry does not imply live availability.
5. Confirm `verify_intelligence_schema` succeeds. The backend starts its bounded worker only when the database schema is ready. The authenticated health response includes worker state, verified-market count, analysis and signal totals, last cycle, and errors.
6. Inspect `/api/v1/signals` and `/api/v1/signals/:id` with an authenticated user. Signals and lifecycle/outcome rows are server-written; clients have read-only RLS access.

## Dashboard decision analysis

The dashboard posts its normalized, closed chart candles and monotonically increasing closed-series revision to the authenticated `/api/v1/decisions/analyze` endpoint. The endpoint validates the bounded snapshot and analyzes those exact candles; it does not fetch a second provider snapshot. Browser cancellation/revision guards and symbol, timeframe and completed-candle identity prevent late results from crossing chart selections; analyses are cached by authenticated user, symbol, timeframe, and completed candle to avoid duplicate work.

The submitted candle payload is still untrusted client input. Structural validation and timestamp closure/freshness checks do not prove provider provenance cryptographically. Do not treat the informational output as a broker instruction. If the chart shows stale/offline data, the user-facing result must be considered degraded; no new decision should be presented as live.

## Pause, resume and failure handling

Set `MARKET_INTELLIGENCE_ENABLED=false` and restart to stop new analysis cycles. Set it to `true` to resume after providers and schema are healthy. This switch affects market observation only; it does not change any execution mode or paper account state.

- Provider outage, stale data or failed probe: the affected market is excluded until a later successful verification. No synthetic candles are used.
- Database/schema failure: workers stay stopped. Apply migrations using the reviewed migration process, then restart and verify readiness.
- Analysis failure: inspect structured backend logs (`market_intelligence_job_failed`) and health `lastError`; the worker retries on a later cycle.
- Signal outcomes use only subsequent verified closed candles. Missing candles do not produce inferred outcomes. Invalidation and horizon completion are persisted as lifecycle events.
- Historical paper tables and audit rows are retained. Do not delete them as part of the UI retirement.

## Verification limits

Local tests and builds do not prove deployed provider availability, migration state, worker operation, or end-to-end signal production. Verify those in the target environment. This system is informational and has no trading execution integration.
