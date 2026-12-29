# ML Backtesting Workspace — Implementation Contract

## Purpose

Add a dedicated, administrator-only visual workspace for the existing offline ML walk-forward backtester. This is separate from the existing Trend Pullback Backtesting Centre. The current ML runner is a local-CSV research CLI; it is not a live data service, strategy replay, or model-promotion workflow.

## Current verified boundary

- `scripts/backtest-ml-csv.ts` runs the production ML feature builders, walk-forward training, validation-only calibration, untouched test folds, cost-aware trade simulation, and majority/momentum baselines.
- `backend/src/trader/historical-data-source.ts` validates CSV history, quote alignment, timestamps, OHLC values, market registry membership, file size/row limits, and computes dataset hashes.
- `scripts/backtest-ml-manifest.ts` supports multiple local instrument files and coverage summaries.
- The existing `/api/v1/backtests` endpoints and `backtest_runs` queue are for the Trend Pullback strategy and must not be silently repurposed for ML.
- The CLI uses Node filesystem streams. A browser upload cannot call it directly, and accepting arbitrary server file paths from an HTTP request would be unsafe.

## Target user experience

Create a separate route, for example `/ml-backtesting`, available only to administrators. Keep the existing `/backtesting` route unchanged.

The workspace should provide:

1. **Dataset import**
   - Upload one MID CSV or a matched BID + ASK CSV pair.
   - Require an explicit instrument from the canonical market registry, source timeframe, IANA timezone, evaluation start/end, and price-side declaration.
   - Validate required headers, timestamp ordering/uniqueness, numeric OHLCV, OHLC invariants, quote alignment, declared price scale, date coverage, and warm-up history.
   - Show the computed dataset fingerprint, provider/source label, coverage, bar count, gaps, flat bars, and whether spread is measured or assumed.
   - Never accept a filesystem path supplied by the browser.

2. **Run configuration**
   - Choose a supported evaluation timeframe and explicit costs: fee per side, round-trip spread (MID only), and slippage per side.
   - Show the actual assumptions in the run summary; do not silently use broker defaults or invent costs.
   - Preserve the existing five-candle prediction horizon and versioned production feature schemas unless a separately reviewed model change is made.

3. **Asynchronous execution**
   - Create a distinct ML backtest job table/queue and worker lifecycle; do not overload Trend Pullback job records.
   - Enforce admin authorization on create, list, detail, and cancellation endpoints.
   - Enforce upload byte/row limits, request rate limits, maximum concurrent jobs, per-job runtime/memory limits, and cleanup/retention rules.
   - Store uploaded raw data in private, short-lived object storage or process a bounded stream into isolated temporary storage. Never use a client-supplied path.
   - Persist dataset metadata and result JSON; keep raw files private and delete them according to an explicit retention policy.
   - Make job state transitions explicit: queued, validating, running, completed, failed, cancelled.

4. **Results**
   - Plot only candles from the uploaded dataset and clearly label the evaluation window and pre-start warm-up region.
   - Show the out-of-sample equity curve and drawdown, with trade markers tied to exact test candle timestamps.
   - Show net return after configured costs, trade count, BUY/SELL counts, win rate, profit factor, average net return, max drawdown, Brier score, log loss, classification metrics, and fold-by-fold results.
   - Compare ML against the existing majority and momentum baselines.
   - Break down performance by direction and market regime. Show sample counts and mark statistically weak/small samples as inconclusive.
   - Include dataset hash, feature schema, model/training parameters, timeframe, timezone, cost assumptions, and software version for reproducibility.
   - Never synthesize missing prices, fill gaps invisibly, or substitute dashboard candles for replay candles.

5. **Research safety**
   - Every report must state that it is an offline historical research result, not a live recommendation or guarantee of future performance.
   - Reports must remain `promotionEligible: false` until a separately reviewed approval workflow consumes verified evidence.
   - A backtest must never place orders, modify live model deployments, or automatically promote a model.
   - Keep train, validation, and test partitions separate. Calibration and all model selection must use training/validation only; untouched test folds remain the final evaluation.

## Recommended implementation sequence

### Phase A — reusable runner boundary (merged; CI verification outstanding)
- PR #25 merged the optional validated MID or matched BID/ASK stream adapters while preserving the CLI file-path mode.
- Regression tests cover in-memory MID, paired BID/ASK, incomplete inputs, and both CLI path adapters.
- The stream adapter is a trusted server boundary only; no HTTP upload or worker invokes it yet.
- GitHub Actions reported failed jobs without step logs on the merge run, so a successful test/typecheck execution has not been verified.

### Phase B — isolated upload and job service (database foundation in PR #26)
- Migration `20261229000000_ml_backtest_jobs.sql` adds a separate `ml_backtest_runs` table, private `ml-backtest-private` Storage bucket, bounded owner-prefixed upload references, a two-active-jobs-per-owner limit, fenced worker leases, cancellation RPC, and service-role-only access.
- The new queue is deliberately independent of `backtest_runs`, which remains dedicated to Trend Pullback.
- The migration is only the database foundation. HTTP upload validation, API endpoints, worker execution, file cleanup/retention, and operational limits still need implementation.
- Upload object keys are constrained to the creator/run prefix; the API must generate UUID-based keys and must never accept a filesystem path from the browser.
- Storage access is private and service-role mediated; no direct authenticated or anonymous object policy is introduced.

### Phase C — visual workspace
Add the admin-only route and page with import/configuration, job progress, saved runs, charts, fold/regime/direction breakdowns, baseline comparisons, and clear validation errors. Reuse the project's existing chart components, but do not reuse the Trend Pullback result types as ML results.

### Phase D — verification
Run frontend, backend, scripts, migration, and full test checks. Add security tests for role enforcement, oversized uploads, malformed CSV, path traversal attempts, cross-user/job access, cancellation races, and retention cleanup. Verify with a real user-supplied historical dataset before making any performance claims.

## Acceptance criteria

- The existing Trend Pullback Backtesting Centre continues to work unchanged.
- An administrator can upload a valid real dataset, run an ML walk-forward job, refresh the page, and retrieve the same persisted report.
- A non-admin cannot upload, list, inspect, or cancel ML backtests.
- Invalid, oversized, misaligned, or insufficient-history datasets fail with actionable validation messages.
- Results show only the exact dataset candles and out-of-sample predictions/trades.
- All reported returns deduct the explicit fee, spread, and slippage assumptions.
- ML, majority, and momentum results are compared on identical untouched test samples.
- No run can place orders or promote a model.
- Automated checks pass, and a real CSV run is inspected before the workspace is described as verified.

## Data required for first end-to-end validation

A real 1-minute CSV for one registry-supported instrument with columns `timestamp,open,high,low,close,volume`, plus sufficient pre-start history for base and higher-timeframe warm-up. For measured spreads, provide matched BID and ASK files with identical timestamps. Secrets and broker credentials are not part of this upload.
