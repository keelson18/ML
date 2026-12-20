import { createHash } from 'node:crypto';
import type { MarketType, Timeframe } from '../../../src/lib/types';
import type { TradeDecision } from '../engines/decision-engine';
import { getSupabaseClient } from '../db';
import { candleSeconds } from '../trader/candle-math';
import { marketAnalysisIdempotencyKey } from './market-analysis-id';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const HORIZON_BARS = 24;

export interface PersistAnalysisInput {
  symbol: string;
  marketType: MarketType;
  timeframe: Timeframe;
  candleTime: number;
  provider: string;
  datasetId: string;
  referencePrice: number;
  decision: TradeDecision;
}

function assetClass(type: MarketType): 'crypto' | 'commodity' | 'forex' | 'index' | 'stock' {
  if (type === 'crypto' || type === 'forex' || type === 'index' || type === 'stock') return type;
  return 'commodity';
}

export async function persistMarketAnalysis(input: PersistAnalysisInput): Promise<{ runId: string; signalId?: string; duplicate: boolean }> {
  const client = getSupabaseClient();
  const candleIso = new Date(input.candleTime * 1000).toISOString();
  const decisionVersion = input.decision.engineVersions['master-decision'] ?? 'unknown';
  const idempotencyKey = marketAnalysisIdempotencyKey({
    symbol: input.symbol, timeframe: input.timeframe, candleTime: candleIso, engineVersions: input.decision.engineVersions,
  });
  const run = {
    idempotency_key: idempotencyKey,
    symbol: input.symbol,
    asset_class: assetClass(input.marketType),
    timeframe: input.timeframe,
    candle_time: candleIso,
    provider: input.provider,
    dataset_id: input.datasetId,
    decision: input.decision,
    engine_versions: input.decision.engineVersions,
  };
  const { data: inserted, error: insertError } = await client.from('market_analysis_runs')
    .upsert(run, { onConflict: 'idempotency_key', ignoreDuplicates: true }).select('id').maybeSingle();
  if (insertError) throw new Error('Market analysis could not be persisted.');
  const runId = typeof inserted?.id === 'string' ? inserted.id
    : (await client.from('market_analysis_runs').select('id').eq('idempotency_key', idempotencyKey).single()).data?.id;
  if (typeof runId !== 'string') throw new Error('Persisted market analysis identifier is unavailable.');

  let signalId: string | undefined;
  if (input.decision.decision === 'BUY' || input.decision.decision === 'SELL') {
    const barSeconds = candleSeconds(input.timeframe, input.candleTime);
    const identityBucket = Math.floor(input.candleTime / (barSeconds * HORIZON_BARS));
    const signalKey = hash([input.symbol, input.timeframe, input.decision.decision, input.decision.strategy,
      input.decision.invalidation ?? '', (input.decision.targets ?? []).map((target) => target.price).join(','), identityBucket].join('|'));
    const signal = {
      signal_key: signalKey,
      analysis_run_id: runId,
      symbol: input.symbol,
      asset_class: assetClass(input.marketType),
      timeframe: input.timeframe,
      direction: input.decision.decision,
      status: 'detected',
      signal_time: candleIso,
      reference_price: input.referencePrice,
      entry_level: input.decision.entry ?? null,
      invalidation_level: input.decision.invalidation ?? null,
      targets: input.decision.targets ?? [],
      expires_at: new Date((input.candleTime + barSeconds * HORIZON_BARS) * 1000).toISOString(),
      confidence_score: input.decision.confidence,
      confidence_label: 'confidence score',
      strategy_version: `${input.decision.strategy}:${decisionVersion}`,
      evidence: input.decision.supportingEvidence,
      contradictions: input.decision.contradictions,
    };
    const { data, error } = await client.from('trading_signals').upsert(signal, {
      onConflict: 'signal_key', ignoreDuplicates: true,
    }).select('id').maybeSingle();
    if (error) throw new Error('Market signal could not be persisted.');
    if (typeof data?.id === 'string') signalId = data.id;
    else {
      const existing = await client.from('trading_signals').select('id').eq('signal_key', signalKey).single();
      if (typeof existing.data?.id === 'string') signalId = existing.data.id;
    }
    if (signalId) {
      const { error: historyError } = await client.from('signal_state_history').upsert([
        { signal_id: signalId, from_state: null, to_state: 'detected', reason: 'A directional decision was produced from a verified closed candle.' },
        { signal_id: signalId, from_state: 'detected', to_state: 'confirmed', reason: input.decision.stages.entryConfirmation.reason },
        { signal_id: signalId, from_state: 'confirmed', to_state: 'active', reason: 'Informational signal published; no order or position was created.' },
      ], { onConflict: 'signal_id,to_state', ignoreDuplicates: true });
      if (historyError) throw new Error('Signal lifecycle history could not be persisted.');
      const { error: activeError } = await client.from('trading_signals')
        .update({ status: 'active', updated_at: new Date().toISOString() })
        .eq('id', signalId)
        .in('status', ['detected', 'confirmed']);
      if (activeError) throw new Error('Signal could not be transitioned to active.');

      const { data: watchlists, error: watchlistError } = await client
        .from('user_watchlists')
        .select('user_id')
        .contains('symbols', [input.symbol]);
      if (watchlistError) throw new Error('Watchlist notification targeting could not be loaded.');
      if (!watchlistError && watchlists?.length) {
        const userIds = [...new Set(watchlists.map((row) => String(row.user_id)).filter(Boolean))];
        const { data: preferences, error: preferencesError } = await client
          .from('user_preferences')
          .select('user_id,notifications')
          .in('user_id', userIds);
        if (preferencesError) throw new Error('Notification preferences could not be loaded.');
        const enabledUserIds = new Set((preferences ?? [])
          .filter((row) => (row.notifications as { marketAlerts?: unknown } | null)?.marketAlerts === true)
          .map((row) => String(row.user_id)));
        const notifications = userIds
          .filter((userId) => enabledUserIds.has(userId))
          .map((userId) => ({
            user_id: userId,
            notification_type: 'market_alert',
            title: `${input.decision.decision} ${input.symbol}`,
            body: `${input.timeframe} informational signal: ${input.decision.explanation}`,
            href: '/signals',
            source_id: signalId,
          }));
        if (notifications.length) {
          const existing = await client.from('in_app_notifications')
            .select('user_id')
            .eq('notification_type', 'market_alert')
            .eq('source_id', signalId);
          if (existing.error) throw new Error('Existing market-alert notifications could not be checked.');
          const existingUserIds = new Set((existing.data ?? []).map((row) => String(row.user_id)));
          const newNotifications = notifications.filter((notification) => !existingUserIds.has(notification.user_id));
          if (newNotifications.length) {
            const insertedNotifications = await client.from('in_app_notifications').insert(newNotifications);
            if (insertedNotifications.error) throw new Error('Market-alert notifications could not be persisted.');
          }
        }
      }
    }
  }

  const { error: watermarkError } = await client.rpc('advance_analysis_watermark', {
    p_symbol: input.symbol,
    p_timeframe: input.timeframe,
    p_candle_time: candleIso,
    p_run_id: runId,
  });
  if (watermarkError) throw new Error('Market analysis watermark could not be advanced.');
  return { runId, signalId, duplicate: !inserted };
}
