# Quantum Intelligence ML database contract

This document defines the boundary between production ML state and offline research.

## Production persistence path

1. The backend obtains the base candle series and every required higher-timeframe series through the configured market-data service.
2. The Supabase ML function calls the shared production feature builder. For MTF models, the feature dataset fingerprint includes the base candles, all required higher-timeframe candles, and the feature-schema version.
3. Training inserts a versioned candidate into `public.ml_model_artifacts`. The artifact stores its feature schema, ordered feature names, weights, normalization values, training dataset identity, calibration evidence, cost assumptions and test metrics.
4. Retraining does not silently activate a candidate. Admin approval or rollback records a new row in `public.ml_model_deployment_events` through the protected deployment RPC. The latest event for a symbol/timeframe is the active-version pointer.
5. Each live prediction is accompanied by a durable row in `public.ml_prediction_observations`, including the model version, feature schema, feature dataset identity, candle origin, prediction horizon, probabilities and numeric feature snapshot. The latest-value prediction table is a cache, not the learning ledger.

## Existing database compatibility

The current migrations already support the regime-aware MTF contract:

- `20261228020000_ml_regime_feature_schema.sql` permits the current base schema `ohlcv-regime-18-v2` and MTF schema `ohlcv-regime-mtf-compact-v2`, while retaining legacy schema identifiers for audit.
- `20261228030000_ml_regime_feature_snapshot.sql` requires all 18 base feature keys, numeric snapshot values, and permits 18–50 keys. The current MTF vectors fit this limit: 42 features for 15m/30m/1h (two 12-feature higher-timeframe blocks) and 30 for 4h (one block).
- `20261228040000_ml_model_deployment_events.sql` creates the append-only deployment audit log with artifact foreign-key lineage and service-role-only access.
- `20261228050000_ml_model_deployment_rpc.sql` serializes deployment changes per symbol/timeframe and rejects stale active-version updates.
- `supabase/tests/ml_regime_feature_schema.test.sql` checks the deployed MTF schema identifier, feature snapshot bounds, and deployment-history RLS/access controls.

No additional database migration is required for the offline MTF backtester: it does not insert, update or delete production records. It uses the same shared MTF feature builder and feature-dataset fingerprinting code, but trains temporary research models locally. It does not load active database weights and cannot approve or deploy a model.

## Rules for future ML changes

- Never change the ordered feature vector without incrementing the feature schema version.
- Keep the backend, Supabase Edge Function, model-artifact validation, prediction validation and database constraints on the same schema contract.
- Include every higher-timeframe series in the feature dataset fingerprint; a base-candle fingerprint alone is insufficient for MTF lineage.
- Persist model candidates before approval, and use deployment events for activation/rollback. Do not overwrite an active artifact or silently promote a retrained candidate.
- Persist prediction outcomes as immutable observations with model and dataset lineage; do not treat a latest-value cache as training history.
- Add a migration whenever a new persisted field, schema identifier, constraint or table is introduced, and verify migrations against a copy of the production schema before deployment.
