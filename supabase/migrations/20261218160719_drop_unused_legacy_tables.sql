-- Remove legacy tables superseded by the current paper-sim, research, ML-artifact and
-- signal systems. All were empty and unreferenced by application code, database
-- functions, or views (verified 2026-12-18). Kept tables that pointed at them lose
-- those foreign keys first so the drops are clean.

ALTER TABLE public.model_versions   DROP CONSTRAINT IF EXISTS model_versions_model_id_fkey;
ALTER TABLE public.strategy_versions DROP CONSTRAINT IF EXISTS strategy_versions_strategy_id_fkey;
ALTER TABLE public.paper_orders     DROP CONSTRAINT IF EXISTS paper_orders_decision_id_fkey;
ALTER TABLE public.paper_orders     DROP CONSTRAINT IF EXISTS paper_orders_account_id_fkey;

DROP TABLE IF EXISTS public.audit_logs CASCADE;
DROP TABLE IF EXISTS public.decision_evidence CASCADE;
DROP TABLE IF EXISTS public.indicator_definitions CASCADE;
DROP TABLE IF EXISTS public.indicator_observations CASCADE;
DROP TABLE IF EXISTS public.knowledge_events CASCADE;
DROP TABLE IF EXISTS public.knowledge_relationships CASCADE;
DROP TABLE IF EXISTS public.learning_experiments CASCADE;
DROP TABLE IF EXISTS public.learning_outcomes CASCADE;
DROP TABLE IF EXISTS public.liquidity_events CASCADE;
DROP TABLE IF EXISTS public.market_contexts CASCADE;
DROP TABLE IF EXISTS public.market_regimes CASCADE;
DROP TABLE IF EXISTS public.markets CASCADE;
DROP TABLE IF EXISTS public.model_deployments CASCADE;
DROP TABLE IF EXISTS public.model_evaluations CASCADE;
DROP TABLE IF EXISTS public.models CASCADE;
DROP TABLE IF EXISTS public.paper_accounts CASCADE;
DROP TABLE IF EXISTS public.paper_positions CASCADE;
DROP TABLE IF EXISTS public.paper_trades CASCADE;
DROP TABLE IF EXISTS public.pattern_events CASCADE;
DROP TABLE IF EXISTS public.patterns CASCADE;
DROP TABLE IF EXISTS public.performance_snapshots CASCADE;
DROP TABLE IF EXISTS public.portfolio_positions CASCADE;
DROP TABLE IF EXISTS public.portfolio_snapshots CASCADE;
DROP TABLE IF EXISTS public.portfolios CASCADE;
DROP TABLE IF EXISTS public.risk_checks CASCADE;
DROP TABLE IF EXISTS public.risk_events CASCADE;
DROP TABLE IF EXISTS public.risk_profiles CASCADE;
DROP TABLE IF EXISTS public.strategies CASCADE;
DROP TABLE IF EXISTS public.strategy_evaluations CASCADE;
DROP TABLE IF EXISTS public.strategy_results CASCADE;
DROP TABLE IF EXISTS public.structure_events CASCADE;
DROP TABLE IF EXISTS public.system_events CASCADE;
DROP TABLE IF EXISTS public.ticks CASCADE;
DROP TABLE IF EXISTS public.trade_decisions CASCADE;
DROP TABLE IF EXISTS public.trade_reviews CASCADE;
DROP TABLE IF EXISTS public.trade_setups CASCADE;
DROP TABLE IF EXISTS public.user_roles CASCADE;
