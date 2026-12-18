# Instrument Verification and AI Prediction Reliability

## Purpose

This document separates three different claims:

1. **Configured:** the instrument exists in the canonical registry and resolves to a provider adapter and source ticker.
2. **Provider-verified:** the provider returned valid, sufficiently deep, fresh closed candles for the requested timeframe during a timestamped probe.
3. **Trading-validated:** a model or strategy demonstrated positive, repeatable, cost-adjusted performance on chronological out-of-sample data.

A configured instrument is not automatically provider-verified. A provider-verified instrument is not automatically profitable or trading-validated.

## Instrument coverage currently configured in the registry

The canonical registry contains these provider-backed asset classes:

| Asset class | Provider | Registry coverage | Important limitations |
|---|---|---|---|
| Crypto spot | Binance.US | Preconfigured USD spot pairs plus runtime-discovered eligible USD spot pairs | USD-quoted spot only; not USDT/USDC, not every global exchange pair |
| Forex | Twelve Data | Registered major and minor pairs | Requires TWELVEDATA_API_KEY; availability and intraday depth depend on the plan |
| Precious metals and energy | Twelve Data | Registered gold, silver, platinum, palladium, WTI, Brent, natural gas and copper symbols | Provider ticker aliases must be verified against live responses |
| US/European indices | Massive | Registered SPX, Nasdaq, Dow, FTSE, DAX and CAC source tickers | Requires MASSIVE_API_KEY; index data entitlements and ticker coverage depend on plan |
| Equities | Massive | Registered US stock symbols | Requires MASSIVE_API_KEY; live streaming is not implemented by this adapter |

Three registry entries are intentionally discoverable but **not supported by a configured adapter**: JP225, HK50 and AUS200. They must remain visibly unavailable until a real provider adapter and verified source mapping are added. The application must not silently pretend these are served by OANDA; no OANDA adapter is currently configured.

The registry is not the same thing as the complete Massive or Twelve Data symbol catalogue. Provider-wide symbol discovery is not implemented for those two adapters. This probe verifies every active configured registry instrument and dynamically discovered Binance.US USD spot instrument; it does not claim to enumerate every ticker available from those vendors.

## Run provider-backed instrument verification

### Requirements

Configure these server-side environment variables in the machine or CI environment running the probe:

- MASSIVE_API_KEY
- TWELVEDATA_API_KEY

Binance.US public market-data endpoints do not require an API key.

### Probe every configured instrument on the 1-hour timeframe

~~~bash
npm ci
npm run probe:markets
~~~

The probe first refreshes Binance.US USD spot discovery, then visits every active provider-supported instrument and checks 50 or more valid, fresh, closed 1-hour candles. It prints one JSON record per instrument/timeframe and a final summary. Missing credentials, unsupported mappings, provider 404s, rate limits, invalid payloads, stale data and insufficient history are not reported as successful.

### Probe every supported timeframe

~~~bash
npm run probe:markets -- --all-timeframes
~~~

This is intentionally slower. The defaults wait 12 seconds between Massive requests, 8 seconds between Twelve Data requests, and 250 milliseconds between Binance.US requests. Adjust the following variables only when the provider plan permits it:

- MARKET_PROBE_MASSIVE_INTERVAL_MS
- MARKET_PROBE_TWELVEDATA_INTERVAL_MS
- MARKET_PROBE_BINANCE_INTERVAL_MS

The supported timeframe list is derived from provider capabilities and the instrument's own supported timeframe declaration.

### GitHub Actions

After this workflow is merged into the default branch, open **Actions → Market instrument verification → Run workflow**. Add the Massive and Twelve Data API keys as repository Actions secrets. Choose the all-timeframes option only when the provider quotas and run duration permit it. The JSONL report is uploaded as an artifact even when the probe exits with failures.


### Train models across the configured market universe

The repository also provides a controlled batch trainer:

~~~bash
SUPABASE_URL=... SUPABASE_ANON_KEY=... ML_SERVICE_API_KEY=... npm run ml:train:markets
~~~

The trainer refreshes Binance.US discovery, skips unsupported mappings, and sends a retrain request for every supported instrument on the configured timeframes. It defaults to 1h, 4h and 1d. The Supabase Edge Function enforces a two-retraining-requests-per-minute limit; the script defaults to a 31-second interval and records each trained/no-edge/failed result. Provider credentials remain on the deployed backend and are never passed from the browser.

The deployed backend must have MASSIVE_API_KEY, TWELVEDATA_API_KEY and ML_SERVICE_API_KEY configured as applicable. The Supabase Edge Function must have BACKEND_URL, ML_SERVICE_API_KEY, SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY configured. The manual workflow supplies SUPABASE_URL, SUPABASE_ANON_KEY and ML_SERVICE_API_KEY as GitHub Actions secrets; the anon JWT satisfies the function gateway's verify_jwt setting, while the separate ML_SERVICE_API_KEY authorizes the protected maintenance operation.

A manual **Train market prediction models** GitHub Actions workflow is also included. It requires SUPABASE_URL, SUPABASE_ANON_KEY and ML_SERVICE_API_KEY as repository secrets. Its JSONL artifact reports model versions, evaluation metrics and instruments that could not be trained. A model marked no-edge is a completed training job but is not authorized as directional evidence.

## AI prediction: current architecture and repaired blockers

The existing ML service is a TypeScript/Supabase Edge Function using logistic regression over 14 OHLCV-derived features. It creates a five-candle forward label, uses a chronological purged train/validation/test split, compares the held-out classifier with a momentum baseline, calibrates expected returns by validation probability bucket, and stores immutable model artifacts.

This is a real training implementation, but it is not yet a professional multi-regime trading model. It is not a transformer, reinforcement-learning agent, or a proven profitable strategy.

### Critical defects addressed in this branch

1. **Training could fail before evaluation.** The validation set was built with x and returns, but the minimum-sample guard read validation.y.length. The guard now checks validation.x.length.
2. **The ML prediction was not connected to the main decision request.** The decision route mocked the ML prediction service in its tests but never called it; the master decision engine therefore received features without an actual model prediction. Authenticated on-demand decisions now request the prediction, attach its model/data/feature lineage, and continue with deterministic analysis if ML is unavailable.
3. **Old model artifacts were never refreshed automatically.** A persisted model could be reused indefinitely. The Edge Function now attempts retraining when an artifact is older than 24 hours. If retraining fails, the old artifact is explicitly downgraded to no-edge for that process and retried no sooner than six hours later.
4. **Bearish probability was misrepresented.** The model's raw probability is P(up). A bearish output with P(up)=0.30 must not be shown to the decision engine as 30% bearish confidence. The API now also returns directional probability (0.70 for that bearish example), and the ML engine uses directional probability. The raw sigmoid score is explicitly marked uncalibrated and the response confidence label remains low until a separate probability calibration stage exists.
5. **Unvalidated ML outputs could affect contradictions.** The master decision now excludes predictions that fail model edge, freshness or lineage checks from directional contradiction and confidence evidence.

### What remains before calling this professional-grade

- The current classifier is binary on labelled directional moves. Neutral candles are excluded from training labels and flat is produced by a probability dead-band; the model does not yet learn a genuine three-class buy/sell/no-trade target.
- Features are primarily single-timeframe OHLCV indicators. The model does not yet learn a complete regime-aware, multi-timeframe feature representation.
- The training fetch is bounded to 1,000 candles. That is insufficient for robust evaluation on many short timeframes and across different market regimes.
- Expected-return buckets are not the same as calibrated directional probabilities. A separate probability calibration procedure and reliability reporting are still required.
- The model is not yet trained against a full trade execution label incorporating entry delay, spread, commissions, slippage, stop/target order, market sessions and realistic fill assumptions.
- Authenticated on-demand decisions and autonomous scheduled signals now attach existing lineage-validated model predictions when available. The scanner uses service-key inference with training disabled, caches missing-model responses, and never launches first-time training across the entire universe during a scan. A separate rate-limited batch-training command/workflow initializes models.
- Signal outcomes and the AI learning journal exist, but they are not yet a validated feedback loop that safely updates the production model. Outcome labels need leakage controls and a chronological holdout.
- Provider terms, market-data redistribution rights and commercial display permissions must be confirmed separately for a public product.

## Professional model acceptance criteria

A model or strategy must not be promoted to production BUY/SELL authority until it passes all of the following:

1. **Point-in-time data:** immutable provider provenance, closed candles only, correct sessions, no look-ahead, no survivorship or future-data leakage.
2. **Regime-aware features:** trend, range, volatility, momentum, market structure and multi-timeframe alignment, computed only from information available at the decision timestamp.
3. **Three outcomes:** buy, sell and no-trade labels with explicit neutral/no-edge examples rather than discarding neutral observations.
4. **Execution-aware labels:** realistic entry, stop, target, horizon, spread, fees, slippage and gap handling; report expectancy in R, not accuracy alone.
5. **Chronological validation:** purged walk-forward folds, untouched final holdout, multiple market regimes, and independent evaluation by asset class and timeframe.
6. **Calibration:** Brier score, log loss, reliability curves and calibrated directional probabilities with sample counts and uncertainty intervals.
7. **Baselines:** compare against no-trade, buy-and-hold where relevant, momentum, and existing deterministic strategies. A model must demonstrate statistically credible improvement after costs.
8. **Risk controls:** trade only when expected net edge exceeds costs and minimum reward/risk; size from risk, cap exposure and correlation, and abstain on poor-quality data.
9. **Shadow and paper validation:** run without live execution, compare predicted outcomes with actual forward outcomes, then paper trade with realistic fills before any production promotion.
10. **Governed learning:** retraining is versioned, reproducible and approval-gated. Failed candidates never overwrite the approved artifact; drift triggers rollback or no-trade, not automatic threshold relaxation.

## Safety and product behavior

A high prediction score is not a promise of profit. The application should display BUY or SELL only when the deterministic setup, model evidence (when available), data quality, higher-timeframe context and risk gates agree sufficiently. Otherwise it should display NO TRADE with a specific reason. The ML model must never override a failed data-quality or risk gate.
