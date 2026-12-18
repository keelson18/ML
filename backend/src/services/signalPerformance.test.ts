import { describe, expect, it } from 'vitest';
import { summarizeSignalPerformance, type PerformanceOutcome, type PerformanceSignal } from './signalPerformance';

const signal = (id: string, status = 'outcome_recorded'): PerformanceSignal => ({
  id, symbol: 'BTCUSD', asset_class: 'crypto', timeframe: '1h', direction: 'BUY',
  status, strategy_version: 'trend-following:1.1.0',
  signal_time: '2026-10-01T00:00:00.000Z', expires_at: '2026-10-02T00:00:00.000Z',
});

describe('signal performance aggregation', () => {
  it('excludes open signals and counts only terminal outcome observations', () => {
    const outcomes: PerformanceOutcome[] = [
      { signal_id: 'win', observed_candle_time: '2026-10-01T02:00:00.000Z', move_pct: 2, target_reached: true, invalidation_reached: false, completed: true, terminal_reason: 'target' },
      { signal_id: 'loss', observed_candle_time: '2026-10-01T03:00:00.000Z', move_pct: -1, target_reached: false, invalidation_reached: true, completed: true, terminal_reason: 'invalidation' },
    ];
    const summary = summarizeSignalPerformance([signal('win'), signal('loss'), signal('open', 'active')], outcomes);
    expect(summary).toMatchObject({
      sampleSize: 2, terminalSignals: 2, openSignals: 1,
      winCount: 1, lossCount: 1, winRate: 0.5, profitFactor: 2,
      expectancyPct: 0.5, invalidationCount: 1, targetCount: 1,
    });
  });

  it('reports null win rate and profit factor for no completed sample', () => {
    const summary = summarizeSignalPerformance([signal('open', 'active')], []);
    expect(summary.sampleSize).toBe(0);
    expect(summary.winRate).toBeNull();
    expect(summary.profitFactor).toBeNull();
    expect(summary.openSignals).toBe(1);
  });

  it('counts expired terminal outcomes separately', () => {
    const outcomes: PerformanceOutcome[] = [
      { signal_id: 'expired', observed_candle_time: '2026-10-02T00:00:00.000Z', move_pct: 0.25, target_reached: false, invalidation_reached: false, completed: true, terminal_reason: 'horizon' },
    ];
    const summary = summarizeSignalPerformance([signal('expired', 'expired')], outcomes);
    expect(summary.expiredCount).toBe(1);
    expect(summary.winCount).toBe(1);
  });
});
