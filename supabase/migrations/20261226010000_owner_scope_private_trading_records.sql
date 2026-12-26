-- Admin role must not grant access to another user's private trading account history.
-- Platform administration uses dedicated audited endpoints; personal trading records stay owner-scoped.
DROP POLICY IF EXISTS trade_plans_owner_admin_read ON public.trade_plans;
DROP POLICY IF EXISTS trade_plans_owner_read ON public.trade_plans;
CREATE POLICY trade_plans_owner_read ON public.trade_plans
  FOR SELECT TO authenticated USING (auth.uid() = account_id);

DROP POLICY IF EXISTS plan_events_owner_admin_read ON public.plan_events;
DROP POLICY IF EXISTS plan_events_owner_read ON public.plan_events;
CREATE POLICY plan_events_owner_read ON public.plan_events
  FOR SELECT TO authenticated USING (auth.uid() = account_id);

DROP POLICY IF EXISTS paper_orders_owner_admin_read ON public.paper_orders;
DROP POLICY IF EXISTS paper_orders_owner_read ON public.paper_orders;
CREATE POLICY paper_orders_owner_read ON public.paper_orders
  FOR SELECT TO authenticated USING (auth.uid() = account_id);

DROP POLICY IF EXISTS trade_journal_owner_admin_read ON public.trade_journal;
DROP POLICY IF EXISTS trade_journal_owner_read ON public.trade_journal;
CREATE POLICY trade_journal_owner_read ON public.trade_journal
  FOR SELECT TO authenticated USING (auth.uid() = account_id);

DROP POLICY IF EXISTS daily_reviews_owner_admin_read ON public.daily_reviews;
DROP POLICY IF EXISTS daily_reviews_owner_read ON public.daily_reviews;
CREATE POLICY daily_reviews_owner_read ON public.daily_reviews
  FOR SELECT TO authenticated USING (auth.uid() = account_id);

DROP POLICY IF EXISTS decision_ledger_owner_admin_read ON public.decision_ledger;
DROP POLICY IF EXISTS decision_ledger_owner_read ON public.decision_ledger;
CREATE POLICY decision_ledger_owner_read ON public.decision_ledger
  FOR SELECT TO authenticated USING (account_id = auth.uid()::text);

DROP POLICY IF EXISTS paper_fills_owner_admin_read ON public.paper_fills;
DROP POLICY IF EXISTS paper_fills_owner_read ON public.paper_fills;
CREATE POLICY paper_fills_owner_read ON public.paper_fills
  FOR SELECT TO authenticated USING (account_id = auth.uid()::text);

DROP POLICY IF EXISTS shadow_trades_owner_admin_read ON public.shadow_trades;
DROP POLICY IF EXISTS shadow_trades_owner_read ON public.shadow_trades;
CREATE POLICY shadow_trades_owner_read ON public.shadow_trades
  FOR SELECT TO authenticated USING (account_id = auth.uid()::text);

DROP POLICY IF EXISTS paper_autopilot_owner_admin_read ON public.paper_autopilot;
DROP POLICY IF EXISTS paper_autopilot_owner_read ON public.paper_autopilot;
CREATE POLICY paper_autopilot_owner_read ON public.paper_autopilot
  FOR SELECT TO authenticated USING (account_id = auth.uid());
