# Prediction Engine Upgrade - Phase A

## Status

Phase A is partially implemented on branch `prediction-engine-v2`.

## Completed

- Three-class label IDs: SELL=0, NO_TRADE=1, BUY=2.
- Neutral examples remain labeled and participate in training.
- Shared softmax classifier with deterministic inverse-frequency class weights.
- Numerically stable softmax inference.
- Per-class confusion, precision, recall, F1, support, macro-F1 and balanced accuracy.
- Chronological purged split support remains connected to training.
- Legacy binary artifact loader rejects artifacts that do not match prediction-v2 metadata.
- Backend prediction contract validates the v2 schema and probability sum.
- ML engine rejects legacy binary and unapproved predictions.
- Additive v2 artifact migration metadata for schema, classes, family and bias.

## Not yet complete

- Causal timestamp-based higher-timeframe and regime feature vectors.
- Separate validation-only calibration and persisted calibration metrics.
- Untouched test promotion criteria for every candidate.
- Cost-aware expected net return and spread/fee/slippage assumptions.
- Outcome-feedback training dataset and stop/target ambiguity policy.
- Approved-model promotion state and rollback automation.
- Live Deno Edge Function verification.
- Instrument-wide provider verification.

## Safety boundary

The Edge Function now requests v2 softmax artifacts. It does not replace the deterministic
decision engine or risk/data/strategy gates. New predictions remain supplementary and
calibration is conservatively false unless a separate validated calibration is present.

## Verification

- Focused prediction foundation tests: passed.
- Backend/frontend TypeScript: passed.
- ESLint: passed.
- Migration version check: passed.
- Deno check: blocked by missing Deno npm dependency layout.
- Full suite/build: pending completion run.
