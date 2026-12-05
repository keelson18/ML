# Trend Detection and Regime Intelligence Repair

## Baseline

- Repository: `keelson18/ML`, branch `main`.
- Starting HEAD: `967287907225275246fcb8adb912aa79355b0788` (`changed data feed`, 2026-12-05T16:36:09Z).
- Ending HEAD: `967287907225275246fcb8adb912aa79355b0788`. Changes are in the working tree and have not been committed.
- The working tree was clean before implementation. No repository instructions file was found.
- No schema migration was added; current decision and journal JSON payloads carry the trend evidence without changing hosted data.

## Implementation

`src/lib/market-structure.ts` now distinguishes insufficient/invalid data from ready structure, uses recent confirmed swings, separates pivot and confirmation timestamps, records point-in-time event provenance, and requires a completed close beyond a normalized structure level for BOS. Wick-only excursions are sweeps. The fixed 3% consolidation override and lookback-wide event-ratio classifier were removed. `src/lib/indicators.ts` exposes pivot confirmation data and Kaufman efficiency ratio; flat RSI is neutral. ADX now waits for a full DX seed and handles zero directional range explicitly.

`src/lib/trend.ts` defines a typed versioned snapshot and centralized `trend-ensemble-1.0.1` configuration. The market-context engine combines structure, +DI/-DI, ADX and its slope, ATR-normalized SMA alignment/slope, RSI/MACD momentum, efficiency ratio, relative ATR, and data sufficiency. Direction, strength, behavior, volatility, and phase are separate fields. Scores include component explanations; confidence is explicitly an evidence score, not a calibrated probability. Unknown or unavailable history is not treated as a range. Range classification requires stable structure, low persistence, flat normalized MA slope, and weak/neutral directional evidence. High volatility does not hide an established direction.

The indicator and regime engines expose those dimensions. Strategy eligibility consumes the same snapshot and records explicit status/reason; eligible strategy contributions are aggregated rather than discarded by a selected-strategy filter. The decision trace includes the snapshot, and the chart decision endpoint builds analysis from the submitted closed candle series. Candle-based idempotency ignores a changing chart revision for the same completed candle. The market-candles API attaches a snapshot computed from the exact candles it returns. The autonomous command center renders the key dimensions and evidence. The trader planner uses the snapshot for directional context while retaining its existing risk gates.

## Dataflow and scope

The implemented shared path is:

`closed canonical candles -> market context/trend snapshot -> strategy eligibility and regime -> master decision trace / market candle response -> command-center presentation`

There is no independent decision-side market fetch. No synthetic candles or trade execution were introduced. Event pivot times and confirmation times are separate to avoid representing a pivot as known before confirmation.

This is not yet whole-platform UI/API coverage of every workflow named in the source prompt. The snapshot includes an explicit unavailable higher-timeframe state because the on-demand decision route supplies one timeframe. Scheduler/backtest/research/coach/signal pages have not all been converted to this same trend snapshot contract, and there is no MTF alignment service that aligns completed bars across timeframes. Existing alert and research artifacts continue their existing representations. These are remaining integration tasks; the current output must not be presented as complete MTF or whole-platform trend intelligence. Trend phase `exhaustion_candidate` is defined but not emitted without validated evidence. Trend config is asset/timeframe neutral at present; thresholds are centralized, but not cohort-calibrated.

## Files changed

- `src/lib/market-structure.ts`, `src/lib/market-structure.test.ts`: point-in-time structure and fixtures.
- `src/lib/indicators.ts`, `src/lib/indicators/adx.ts`: swing confirmation, efficiency ratio, RSI/ADX behavior.
- `src/lib/trend.ts`: shared snapshot types and versioned configuration.
- `backend/src/engines/market-context-engine.ts`, `regime-engine.ts`, `indicator-engine.ts`, `market-structure-engine.ts`, `orchestrator.ts`, `strategy-engine.ts`, `decision-engine.ts`, `contracts.ts`: engine calculation and propagation.
- `backend/src/engines/trend-intelligence.test.ts`, `market-structure-engine.test.ts`, `decision-engine.test.ts`: deterministic ensemble and integration tests.
- `backend/src/routes/market.ts`, `decisions.ts`, `backend/src/routes/decisions.test.ts`: same-series snapshot API, decision evidence, completed-candle idempotency.
- `backend/src/trader/planner.ts`: planner directional context.
- `src/lib/backend-api.ts`, `src/components/AutonomousCommandCenter.tsx`: response types and presentation.

## Verification

Results recorded from this working tree:

- `npm run typecheck` — passed.
- `npm run backend:typecheck` — passed.
- `npm run lint` — passed.
- `npm run build` — passed (`vite build`, 1,602 modules transformed).
- Focused engine suite: `npm test -- --run src/lib/market-structure.test.ts backend/src/engines/trend-intelligence.test.ts backend/src/engines/market-structure-engine.test.ts backend/src/engines/decision-engine.test.ts` — passed, 4 files / 60 tests.
- Affected route suite: `npm test -- --run backend/src/routes/decisions.test.ts backend/src/routes/learning-research.test.ts` — passed, 2 files / 26 tests.
- `npm run check:env` — failed on pre-existing `.env.example` omissions and undocumented-variable comments.
- `npm run check:ui-layout` — failed on existing small-text utility findings in unrelated admin/backtest/signal/trader page files.
- `npm run check:priority-test-stubs` — passed; 40 test files scanned.
- `npm run check:secrets` — failed on findings in reachable Git history (Supabase local CLI state, credential-shaped values, and key-shaped material). No secret values are reproduced here; repository history needs a separate security response and credential rotation where applicable.
- `npm run check:migration-versions` — passed; 64 migration files have unique versions.
- Full `npm test` — passed, 107 files / 664 tests.
- `git diff --check` — passed; Git printed line-ending normalization notices for four edited files.

## Remaining limitations

1. Higher-timeframe alignment and shared MTF snapshots are not implemented; they are reported unavailable.
2. Whole-platform consumers named in the prompt (scheduler, replay/backtest, learning/research, coach, signal history, and all page surfaces) are not yet uniformly migrated to the shared snapshot.
3. Asset-class/timeframe-specific configuration and empirical calibration are not included.
4. Environment documentation and historical secret-scan findings predate this change and remain unresolved.
5. Do not infer that a successful unit/build suite proves live provider or hosted-database behavior; no hosted data was modified.
