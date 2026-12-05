# Verification and operational checklist

## Product behavior

- Product APIs and navigation expose market analysis and signals; legacy `/api/v1/paper/*`, `/api/v1/trader/*`, and `/api/v1/positions*` routes return `410 Gone`. The paper scheduler is not started. Historical paper tables/records remain retained.
- Analysis runs only for adapter-supported markets whose provider availability is verified and whose latest market data contains enough fresh, verified closed candles. There is no candle fabrication.
- Analysis runs and BUY/SELL informational signals are persisted with provider and dataset provenance, decision evidence, engine version, and append-only lifecycle events. Signals never create simulated or live orders.
- Outcome observations use later verified closed candles and persist observed price, directional move, favorable/adverse excursion, target/invalidation contact, and provider/dataset provenance. An invalidation contact ends the signal; otherwise its 24-candle horizon ends as `outcome_recorded`.
- Analysis confidence remains `0..1` internally and is presented as a percentage in UI consumers. This value is a confidence score, not a calibrated probability unless a separate calibration artifact says so.
- The authenticated on-demand decision route analyzes the same bounded chart candle snapshot used by the dashboard. It computes ML feature values from that snapshot but does not fetch a second prediction or market-data snapshot. Autonomous scheduler analysis remains a separate server-owned workflow.
- On-demand candle inputs are untrusted client data: the route validates OHLCV shape/order, count, symbol/timeframe support, completed-candle closure, and freshness. Requests carry a closed-series revision and responses carry the completed-candle identity; neither is a cryptographic provider attestation.
- The master engine returns `BUY`, `SELL`, or `NO_TRADE`, with a structured decision trace. Directional evidence without a structurally supplied entry/invalidation/target plan produces `NO_TRADE`; ATR-derived synthetic levels are not published.

## Deployment checklist

1. Set server-only Supabase URL and service credential, plus provider credentials. Keep privileged values out of `VITE_` variables.
2. Apply `supabase/migrations/20261130000000_autonomous_market_intelligence.sql` through the existing reviewed database migration process. Do not reset or replay an existing database.
3. Confirm `verify_intelligence_schema` returns `ok: true` (market analysis, signal lifecycle/outcomes, backtest and research tables).
4. Configure `MARKET_INTELLIGENCE_ENABLED=true`, `MARKET_INTELLIGENCE_CONCURRENCY` (1–16), `MARKET_INTELLIGENCE_POLL_MS` (10,000–3,600,000), and `MARKET_INTELLIGENCE_TIMEFRAMES` (supported: `5m,15m,1h,4h,1d,1w,1M`).
5. Supply provider credentials and confirm candidate instruments become probe-verified. The worker only analyzes active registry instruments with adapter support and verified provider availability.
6. Confirm authenticated `/api/v1/me/health` reports worker state, verified markets, analyses, signals, cycle time, and errors. Check structured logs for `market_intelligence_job_failed`.
7. Use authenticated `/api/v1/signals` and `/api/v1/signals/:id` to inspect persisted records. Verify another user's identity cannot write/alter signals and that direct paper writes are denied by database grants/RLS.
8. Disable monitoring with `MARKET_INTELLIGENCE_ENABLED=false`; restarting with it enabled resumes observation. This does not enable execution.

## Local verification commands

```text
npm run test
npm run typecheck
npm run backend:typecheck
npm run lint
npm run build
```

These commands do not prove deployment credentials, migration state, live provider coverage, multi-instance behavior, or persistent worker operation. Those require verification against the target environment. No database migration was applied by this implementation.

## Remaining implementation limits

- Autonomous market analysis and signal persistence are implemented as bounded worker behavior; global coverage depends on enabled provider access and probes.
- Outcome evaluation is candle-based and does not model fills, costs, slippage, or tradability. It is descriptive research, not realized return or proof of profitability.
- AI research experimentation, autonomous discovery queues, knowledge promotion/rollback workflow, and continuous learning are not yet autonomous. Existing research/backtest interfaces and persistence remain available, but no new self-modifying path was added.
- Autonomous scheduler decisions currently omit ML predictions; the authenticated on-demand decision route may include server-fetched ML evidence.
- Deployment migration, RLS verification, provider checks, and runtime screenshots must be completed in the target environment.
