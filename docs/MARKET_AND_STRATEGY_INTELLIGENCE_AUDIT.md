# Market and Strategy Intelligence Audit

## Scope and repository state

Audit performed against commit `c4ed6e9` (`hardening decision engine`) on 2026-11-30. The working tree was clean before this audit. No remote tip was checked. The user-provided Advanced Market, Pattern, Strategy & Decision Intelligence specification is the governing new specification. The closest existing master transformation/architecture material is `docs/archive/GreenHill_Chief_Engineer_Spec.md`; it describes a different product architecture and is archival. The current architecture audit in `docs/AUTONOMOUS_TRADING_INTELLIGENCE_AUDIT.md` is also reviewed; it records a prior separate signal-first transformation and its limitations. No `AGENTS.md` was found in the repository file listing.

## Current code recheck (2026-12-05)

The local checkout was clean at `6e6169a` (`main`, matching locally recorded `origin/main`). Fetching was blocked because `.git/FETCH_HEAD` is read-only. At that commit, the chart/backend candle split, browser recommendation fallback, ATR/3R trade-plan fallback, and public `WATCH` result were confirmed and repaired by the implementation update documented in the implementation report. On-demand analysis now receives the authenticated chart's bounded candle snapshot and revision; the backend validates it and does not fetch a separate market snapshot. The backend decision is the sole command-center authority, and each result carries a structured decision trace.

Still open: the engine does not receive aligned multi-timeframe series; the trace reports missing higher-timeframe context. Strategy eligibility and point-in-time pattern lifecycle are incomplete, confidence is heuristic, and the client snapshot is structurally validated but not cryptographically provider-attested. The on-demand decision is not itself a persisted lifecycle-managed signal. These gaps are not represented as completed work.

## Existing data path

Provider adapters and availability checks feed `marketDataService`. On-demand decision API routes pass closed-candle/data provenance to `decisionService.analyze`, which requires at least 60 candles, builds an analysis-only context and calls `masterDecisionEngine`. The master engine invokes market context, structure, liquidity, indicators, patterns, regime, strategies, risk, portfolio, contradiction, confidence and reasoning engines, then writes an auditable decision through the decision service. Autonomous monitoring in `autonomy/market-intelligence.ts` iterates provider-verified active markets and configured timeframes, selects fresh completed candles, runs the same decision service, persists analysis/signal records, and evaluates outcomes. Signal APIs are read-only. AI research and backtesting are separate persisted workflows; no validated research promotion path into production strategy configuration was verified.

## Capability findings

| Area | Status | Evidence and gaps |
|---|---|---|
| Market data quality and provenance | Partially implemented | Provider, dataset, fetch time, closure and freshness flow into decision contexts. Scheduler rejects stale/incomplete data. Instrument support is provider capability based. Calendar-closed behavior and provider limits constrain coverage. |
| Market regime | Partially implemented | Regime engine classifies broad trending/ranging/high/low volatility/breakout/uncertain labels. Classification primarily wraps market-context output, uses ATR percentage thresholds and structural trend; strength direction, weak/strong trend, expansion/contraction, transition evidence and calibration are not adequately represented. |
| Candle patterns | Partially implemented | Pattern engine calls real candle detectors and context scoring, not display-only labels. Confirmed-vs-detected lifecycle, full requested pattern coverage and complete structural/liquidity/multi-timeframe context are not demonstrated. Patterns are evidence, but strategy integration can still be affected by legacy strategy code. |
| Market structure | Partially implemented; historical repaint risk | Swing/HH-HL/LH-LL/BOS/CHoCH code exists and has tests. It analyzes a trailing window and `findSwings` confirms pivots using right-side candles; there is no explicit event confirmation timestamp/provisional state contract. Historical events are therefore not proven point-in-time safe and may be revised at the right edge. Structural levels, invalidation, failed breakout and retest lifecycle are incomplete. |
| Liquidity and price delivery | Partially implemented | Existing SMC utilities detect zones, sweeps, order blocks and FVGs. Sweep evidence is explicitly labeled inferred/potential. Equal-high/low, displacement, mitigation and invalidation semantics are not all complete; no order-flow data is inferred. |
| Indicators | Partially implemented | SMA/EMA, RSI, MACD, ATR and ADX are computed. Parameters are mostly fixed in engine calls; VWAP, stochastic, ROC, Donchian and trusted volume indicators are not verified as integrated. Warm-up and reference-value validation are incomplete. Indicator evidence overlaps with context/regime outputs. |
| Strategy registry/evaluation | Partially implemented; material gap | Strategies are modular in `src/lib/strategies`; registry-like definitions and diagnostics exist. Strategy engine chooses one `selectBestStrategy` and also evaluates all strategies. Selection is not demonstrably conditioned on regime, validated performance cohorts, sample-size reliability, or all specified registry metadata. Strategy families in the request are not all evidenced. |
| Multi-timeframe | Partially implemented / disconnected from decision | Multi-timeframe UI and historical audits exist. The decision context and scheduler analyze one timeframe per invocation; cross-timeframe agreement/conflict is not passed to the master decision engine in the inspected path. Timestamp-aligned completed-candle aggregation requires validation. |
| Evidence and contradictions | Partially implemented | Typed evidence, contradiction and confidence engines are wired to the master decision. Correlation groups are supported by contract but the inspected evidence builders do not consistently assign them; correlated indicators can be counted repeatedly. Missing-evidence accounting and configurable/versioned weights are incomplete. |
| Decision engine | Implemented with important mismatch | Decision gates data quality, contradictions, confirmation and confidence; NO_TRADE/WATCH exist. User asks BUY/SELL/NO TRADE, while API currently also returns WATCH. The entry fallback derives invalidation from ATR and targets at 3R, which is a synthetic plan rather than a structural opportunity assessment; values are omitted if invalid. Confidence combines heuristic and model inputs, but calibration evidence is limited. |
| Signal lifecycle and outcomes | Partially implemented | Migration and persistence support analysis runs, signals, lifecycle history, outcomes and watermarks. Scheduler persists decisions and evaluates subsequent candle excursions; these are descriptive outcomes, not simulated trades. Outcome aggregation/calibration, robust overlap handling and durable restart-safe watermarks need verification. |
| Autonomous research / promotion | Partially implemented; not production-connected | Research tables, routes, collection and validation/backtest workflows exist. Prior audit says research advances on endpoint invocation, not continuously. No controlled promotion/rollback path into production strategy versions was verified. |
| Backtesting and validation | Partially implemented | Queue-backed worker, replay, walk-forward and robustness/report helpers exist. Full optimization, regime-specific strategy evidence, data leakage controls across every experiment, and broad out-of-sample acceptance are not demonstrated by this audit. |
| Monitoring | Partially implemented | Bounded candle scheduler has concurrency, verified provider coverage, completed-candle gating, deduplication and retry delay. Durable processing watermarks, backpressure/resource monitoring and instrument-specific session correctness need further verification. |
| News/events | Missing or external dependency | No connected reliable scheduled-event/news source was verified. No sentiment-only decisions should be introduced. |
| UI | Partially implemented | Signal intelligence and research/backtest workspaces exist, but completeness against requested market/strategy/evidence lifecycle views and live backend sourcing needs a component/API audit. |
| Security and storage | Implemented in part; deployment verification open | Supabase/PostgreSQL migrations, authenticated routes, admin guards, service-side writes and RLS patterns exist. Applied deployment migration state and live RLS behavior were not verified. No broker execution is part of this analysis path. |

## Reusable components

- Canonical market registry, provider capabilities, market availability and market-data service.
- Closed-candle selection, freshness and data-quality validation.
- Modular context, structure, liquidity, indicator, pattern, regime, strategy, decision, contradiction, confidence and reasoning engines.
- Existing candle/chart pattern and SMC utilities.
- Decision evidence persistence, signal lifecycle migration, scheduler and outcome evaluator.
- Research registration/collection/governance, backtest job worker, walk-forward and robustness helpers.
- Supabase/PostgreSQL as authoritative storage, Fastify auth/admin guards, RLS, and existing UI pages.

## Main duplicated or disconnected behavior

- Market context computes ATR/RSI/structure separately from indicator/regime engines, creating repeated, potentially correlated evidence.
- Strategy selection chooses a single best strategy without a demonstrated regime/performance eligibility gate, while running the full set separately.
- Multi-timeframe analysis is present in product surface/history but not connected to the inspected decision call context.
- Browser-facing legacy signal/pattern/strategy helpers may coexist with the canonical backend decision; they must not be treated as authoritative without checking their call sites.
- Research/backtest records do not presently drive controlled, versioned production strategy promotion.

## Recommended implementation sequence

1. Add characterization and reference tests for current market structure, indicators, patterns and decisions before altering behavior; explicitly test right-edge swing confirmation and no-lookahead properties.
2. Extend regime classification and evidence provenance using independent structure, volatility, momentum and behavior features; record invalidation criteria and avoid uncalibrated probability claims.
3. Formalize pattern state (detected/confirmed/setup), point-in-time structure event confirmation, and liquidity event criteria while reusing existing detectors.
4. Add strategy metadata/evaluation contracts and regime/timeframe eligibility, reliability-aware performance cohorts, and rejection reasons; connect multi-timeframe completed-candle context.
5. Normalize evidence correlation groups and missing/contradicting evidence; remove synthetic entry/stop/target construction unless a documented risk model supports it.
6. Complete signal outcome aggregation/calibration and durable idempotent monitoring state.
7. Connect research experiments to an auditable approval, promotion, monitoring and rollback workflow; keep discoveries inert until promoted.
8. Add news/event awareness only after a reliable provider and provenance contract are available; extend UI with live backend evidence and validation status.

This audit is based on code and repository documentation. It does not establish live provider coverage, production database migration state, or full runtime behavior.
