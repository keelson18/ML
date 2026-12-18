import type { Candle, Timeframe } from '../../../src/lib/types';
import { getSupabaseClient } from '../db';
import { resolveSignalTerminalOutcome } from './signalLifecycle';

interface ActiveSignal {
  id: string; symbol: string; timeframe: Timeframe; direction: 'BUY' | 'SELL';
  signal_time: string; expires_at: string; reference_price: number;
  invalidation_level: number | null; targets: Array<{ price: number }>;
}

/** Evaluates only verified closed candles supplied by the market-data scheduler. */
export async function evaluateSignalOutcomes(input: {
  symbol: string; timeframe: Timeframe; candle: Candle; provider: string; datasetId: string;
}): Promise<{ evaluated: number; terminal: number }> {
  const client = getSupabaseClient();
  const candleIso = new Date(input.candle.time * 1000).toISOString();
  const { data: signals, error } = await client.from('trading_signals').select(
    'id,symbol,timeframe,direction,signal_time,expires_at,reference_price,invalidation_level,targets',
  ).eq('symbol', input.symbol).eq('timeframe', input.timeframe).eq('status', 'active')
    .lt('signal_time', candleIso).limit(250);
  if (error) throw new Error('Active signals could not be loaded for outcome evaluation.');
  let evaluated = 0;
  let terminalCount = 0;
  for (const raw of signals ?? []) {
    const signal = raw as unknown as ActiveSignal;
    const reference = Number(signal.reference_price);
    if (!Number.isFinite(reference) || reference <= 0) continue;
    const direction = signal.direction === 'BUY' ? 1 : -1;
    const movePct = ((input.candle.close / reference) - 1) * 100 * direction;
    const favourablePct = Math.max(0, ((direction === 1 ? input.candle.high : input.candle.low) / reference - 1) * 100 * direction);
    const adversePct = Math.min(0, ((direction === 1 ? input.candle.low : input.candle.high) / reference - 1) * 100 * direction);
    const targetLevels = Array.isArray(signal.targets) ? signal.targets.map((item) => Number(item.price)).filter(Number.isFinite) : [];
    const targetReached = targetLevels.some((target) => direction === 1 ? input.candle.high >= target : input.candle.low <= target);
    const invalidation = signal.invalidation_level === null ? null : Number(signal.invalidation_level);
    const invalidationReached = invalidation !== null && (direction === 1 ? input.candle.low <= invalidation : input.candle.high >= invalidation);
    const { data: priorRows, error: priorError } = await client.from('signal_outcome_evaluations')
      .select('max_favourable_pct,max_adverse_pct').eq('signal_id', signal.id).order('observed_candle_time', { ascending: false }).limit(1);
    if (priorError) throw new Error('Prior signal outcome observations could not be loaded.');
    const prior = priorRows?.[0];
    const maxFavourable = Math.max(Number(prior?.max_favourable_pct ?? 0), favourablePct);
    const maxAdverse = Math.min(Number(prior?.max_adverse_pct ?? 0), adversePct);
    const horizonComplete = input.candle.time * 1000 >= Date.parse(signal.expires_at);
    const terminalOutcome = resolveSignalTerminalOutcome({ invalidationReached, targetReached, horizonComplete });
    const { error: upsertError } = await client.from('signal_outcome_evaluations').upsert({
      signal_id: signal.id, observed_candle_time: candleIso, observed_price: input.candle.close,
      max_favourable_pct: maxFavourable, max_adverse_pct: maxAdverse, move_pct: movePct,
      invalidation_reached: invalidationReached, target_reached: targetReached,
      completed: horizonComplete || invalidationReached || targetReached,
      terminal_reason: terminalOutcome.terminalReason,
      data_provider: input.provider, dataset_id: input.datasetId,
    }, { onConflict: 'signal_id,observed_candle_time', ignoreDuplicates: true });
    if (upsertError) throw new Error('Signal outcome observation could not be persisted.');
    evaluated += 1;
    const nextState = terminalOutcome.state;
    if (nextState) {
      const reason = terminalOutcome.terminalReason === 'invalidation'
        ? 'A subsequent verified closed candle crossed the signal invalidation level.'
        : terminalOutcome.terminalReason === 'target'
          ? 'A subsequent verified closed candle reached the signal target before invalidation.'
          : 'The configured 24-candle observation horizon completed without reaching target or invalidation.';
      const { error: updateError } = await client.from('trading_signals').update({ status: nextState, updated_at: new Date().toISOString() })
        .eq('id', signal.id).eq('status', 'active');
      if (updateError) throw new Error('Signal lifecycle status could not be updated.');
      const { error: historyError } = await client.from('signal_state_history').upsert({
        signal_id: signal.id, from_state: 'active', to_state: nextState, reason,
        details: {
          observed_candle_time: candleIso,
          data_provider: input.provider,
          dataset_id: input.datasetId,
          terminal_reason: terminalOutcome.terminalReason,
        },
      }, { onConflict: 'signal_id,to_state', ignoreDuplicates: true });
      if (historyError) throw new Error('Signal lifecycle transition could not be persisted.');
      terminalCount += 1;
    }
  }
  return { evaluated, terminal: terminalCount };
}
