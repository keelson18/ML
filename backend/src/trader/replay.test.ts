import { describe, expect, it } from 'vitest';
import type { Candle } from '../../../src/lib/types';
import type { TradePlan } from './types';
import { evaluateCostSensitivity, replayClosedCandles, ReplayCancelledError, walkForward } from './replay';
import { traderConfig } from './config';
import { evaluatePaperEntryRiskGate } from './risk';
import type { PaperAccountState } from '../engines/paper-execution';

const plan: TradePlan = {
  id: 'replay-plan', accountId: 'paper', symbol: 'BTCUSD', side: 'long', setupType: 'trend-pullback', htfBias: 'bull',
  zone: { low: 98, high: 100 }, trigger: { kind: 'close_above_level', level: 100 }, invalidation: 95,
  targets: [{ price: 110, fractionOfPosition: 1 }], minRR: 2, expiresAtBar: 20, thesis: 'pre-registered', falsification: 'close below 95',
  grade: 'A', status: 'WATCHING', contextSnapshot: {}, engineVersions: { planner: 'test-1' }, datasetId: 'fixture-v1',
  createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString(),
};
const bar = (time: number, values: Partial<Candle> = {}): Candle => ({ time, open: 99, high: 101, low: 98, close: 101, volume: 1_000, ...values });

describe('shared replay core', () => {
  // Workers can cancel only at deterministic closed-bar boundaries and report bounded progress.
  it('supports cooperative cancellation and bar progress', () => {
    const progress: Array<[number, number]> = [];
    expect(() => replayClosedCandles({ symbol: 'BTCUSD', timeframe: '15m', candles: [bar(900)], datasetId: 'cancel-test',
      shouldCancel: () => true, onProgress: (done, total) => progress.push([done, total]) })).toThrow(ReplayCancelledError);
    expect(progress).toEqual([]);
    const completed: Array<[number, number]> = [];
    const replay = replayClosedCandles({ symbol: 'BTCUSD', timeframe: '15m', candles: [bar(900)], datasetId: 'progress-test',
      shouldCancel: () => false, onProgress: (done, total) => completed.push([done, total]) });
    expect(replay.barsProcessed).toBe(1);
    expect(completed).toEqual([[1, 1]]);
  });

  it('limits planner visibility to closed candles and enforces next-bar fills', () => {
    const observedLengths: number[] = [];
    const result = replayClosedCandles({
      symbol: 'BTCUSD', timeframe: '15m' as const, candles: [bar(900), bar(1800, { open: 101, high: 105, low: 101, close: 104 }), bar(2700, { open: 104, high: 112, low: 103, close: 111 })],
      datasetId: 'fixture-v1', shadowMode: false,
      plansAt: (history) => { observedLengths.push(history.length); return history.length === 1 ? [plan] : []; },
      gate: () => ({ approved: true, quantity: 1 }),
    });
    expect(observedLengths).toEqual([1, 2, 3]);
    expect(result.trades).toHaveLength(1);
    expect(result.trades[0]?.entryTime).toBe(1800);
    expect(result.trades[0]?.exitTime).toBe(2700);
    expect(result.datasetId).toBe('fixture-v1');
    expect(result.configHash).toMatch(/^[a-f0-9]{64}$/);
    const repeated = replayClosedCandles({
      symbol: 'BTCUSD', timeframe: '15m' as const, candles: [bar(900), bar(1800, { open: 101, high: 105, low: 101, close: 104 }), bar(2700, { open: 104, high: 112, low: 103, close: 111 })],
      datasetId: 'fixture-v1', shadowMode: false,
      plansAt: (history) => history.length === 1 ? [plan] : [],
      gate: () => ({ approved: true, quantity: 1 }),
    });
    expect(repeated).toEqual(result);
    expect(result.trades[0]?.barsHeld).toBe(1);
  });

  // The initial deposit is an effective replay setting and is not replaced by the global paper-account default.
  it('uses a run-specific initial deposit and hashes risk settings', () => {
    const input = { symbol: 'BTCUSD', timeframe: '15m' as const, candles: [bar(900)], datasetId: 'deposit-run', shadowMode: false };
    const base = replayClosedCandles({ ...input, config: { feeRate: 0, slippageRate: 0, initialEquity: 2_500, riskPercent: 0.5 } });
    const changed = replayClosedCandles({ ...input, config: { feeRate: 0, slippageRate: 0, initialEquity: 2_500, riskPercent: 1 } });
    expect(base.equityCurve[0]?.balance).toBe(2_500);
    expect(base.equityCurve[0]?.equity).toBe(2_500);
    expect(changed.configHash).not.toBe(base.configHash);
  });

  it('replays a 4h thesis breach as an exit on the next management candle', () => {
    const result = replayClosedCandles({
      symbol: 'BTCUSD', timeframe: '15m', candles: [bar(900), bar(1800, { open: 101, high: 105, low: 101, close: 104 }), bar(14_100), bar(14_400)],
      invalidationCandles: [bar(0, { open: 96, high: 97, low: 93, close: 94 })],
      datasetId: 'thesis-invalidation-replay', shadowMode: false,
      plansAt: (history) => history.length === 1 ? [plan] : [],
      gate: () => ({ approved: true, quantity: 1 }),
    });
    expect(result.trades).toHaveLength(1);
    expect(result.trades[0]).toMatchObject({ exitTime: 14_400, exitReason: 'thesis-invalidated' });
  });

  // Replay management must receive the same closed-history ATR and swing levels as paper management.
  it('applies ATR and swing trailing stops from candle history', () => {
    const candles = Array.from({ length: 19 }, (_, index) => bar(index * 900));
    candles[14] = bar(14 * 900, { open: 99, high: 100, low: 98, close: 99 });
    candles[15] = bar(15 * 900, { open: 99, high: 102, low: 98, close: 101 });
    candles[17] = bar(17 * 900, { open: 108, high: 115, low: 107, close: 112 });
    candles[18] = bar(18 * 900, { open: 106, high: 108, low: 104, close: 105 });
    const trailingPlan = { ...plan, targets: [{ price: 200, fractionOfPosition: 1 }] };
    const result = replayClosedCandles({
      symbol: 'BTCUSD', timeframe: '15m', candles, datasetId: 'trailing-management', shadowMode: false,
      plansAt: (_history, index) => index === 15 ? [trailingPlan] : [],
      gate: () => ({ approved: true, quantity: 1 }),
    });

    expect(result.trades).toHaveLength(1);
    expect(result.trades[0]).toMatchObject({ exitTime: 18 * 900, exitReason: 'stop' });
  });

  // Partial exits remain one completed position-level trade and the ending open position is marked to market.
  it('aggregates partial exits and reports marked equity for positions still open at the end', () => {
    const partialPlan = { ...plan, targets: [
      { price: 102, fractionOfPosition: 0.4 }, { price: 104, fractionOfPosition: 0.6 },
    ] };
    const partial = replayClosedCandles({
      symbol: 'BTCUSD', timeframe: '15m', candles: [bar(900), bar(1800), bar(2700, { high: 105, close: 104 })],
      datasetId: 'partial-exits', shadowMode: false,
      plansAt: (_history, index) => index === 0 ? [partialPlan] : [], gate: () => ({ approved: true, quantity: 1 }),
    });
    expect(partial.trades).toHaveLength(1);
    expect(partial.trades[0]?.exits).toHaveLength(2);
    expect(partial.openPositions).toHaveLength(0);

    const openPlan = { ...plan, targets: [
      { price: 102, fractionOfPosition: 0.4 }, { price: 200, fractionOfPosition: 0.6 },
    ] };
    const open = replayClosedCandles({
      symbol: 'BTCUSD', timeframe: '15m', candles: [bar(900), bar(1800), bar(2700, { close: 103, high: 104 })],
      datasetId: 'open-at-end', shadowMode: false,
      plansAt: (_history, index) => index === 0 ? [openPlan] : [], gate: () => ({ approved: true, quantity: 1 }),
    });
    expect(open.openPositions).toHaveLength(1);
    expect(open.openPositions[0]?.exits).toHaveLength(1);
    expect(open.equityCurve.at(-1)?.equity).toBeGreaterThan(open.equityCurve.at(-1)?.balance ?? 0);
  });

  // Position totals include opening and closing costs exactly once across their fill legs.
  it('reports total entry and exit costs without double counting', () => {
    const result = replayClosedCandles({
      symbol: 'BTCUSD', timeframe: '15m', candles: [bar(900), bar(1800, { open: 101, high: 105, low: 101, close: 104 }),
        bar(2700, { open: 104, high: 112, low: 103, close: 111 })],
      datasetId: 'position-cost-total', shadowMode: false, plansAt: (history) => history.length === 1 ? [plan] : [],
      gate: () => ({ approved: true, quantity: 1 }), config: { feeRate: 0.01, slippageRate: 0.01 },
    });
    expect(result.trades[0]?.fees).toBeCloseTo(2.1091);
    expect(result.trades[0]?.slippage).toBeCloseTo(2.11);
    expect(result.trades[0]?.pnlAfterCosts).toBeCloseTo(4.7809);
  });

  // A single-symbol candle stream cannot safely execute a plan for a different market.
  it('rejects plans whose symbol does not match the replay candle series', () => {
    expect(() => replayClosedCandles({
      symbol: 'BTCUSD', timeframe: '15m', candles: [bar(900)], datasetId: 'wrong-symbol', shadowMode: false,
      plansAt: () => [{ ...plan, symbol: 'ETHUSD' }],
    })).toThrow('does not match the replay symbol');
  });

  // Replay must enforce the per-symbol daily cap after an earlier same-day position closes.
  it('rejects a second same-symbol entry on the same UTC day', () => {
    const secondPlan = { ...plan, id: 'second-same-day', targets: [{ price: 200, fractionOfPosition: 1 }] };
    const candles = [
      bar(900), bar(1_800), bar(2_700, { open: 99, high: 101, low: 94, close: 99 }),
      bar(3_600), bar(4_500),
    ];
    const result = replayClosedCandles({
      symbol: 'BTCUSD', timeframe: '15m', candles, datasetId: 'per-symbol-daily-cap', shadowMode: false,
      plansAt: (_history, index) => index === 0 ? [plan] : index === 3 ? [secondPlan] : [],
    });

    const repeatedEntryPlan = result.finalPlans.find((candidate) => candidate.id === secondPlan.id);
    expect(repeatedEntryPlan).toBeDefined();
    expect(repeatedEntryPlan?.lastReason).toContain('Daily trade cap for BTCUSD reached');
  });

  // The shared gate must reject a correlated position when valid marks are available.
  it('blocks a second open position in the same correlation cluster', () => {
    const account = {
      accountId: 'risk-test', cash: 99_900, trades: [],
      positions: [{ id: 'btc-open', symbol: 'BTCUSD', assetId: 'BTCUSD', side: 'buy', quantity: 1,
        entryPrice: 100, entryFee: 0, stopLoss: 95, status: 'open', openedAt: new Date(0).toISOString() }],
    } as unknown as PaperAccountState;
    const result = evaluatePaperEntryRiskGate({
      account, plan: { ...plan, symbol: 'ETHUSD' }, entryPrice: 100, timestampMs: Date.now(),
      timeframe: '15m', markPrices: { BTCUSD: 100 },
    });
    expect(result.reason).toContain('Correlation cluster limit reached');
  });

  // Replay must apply the same recent-loss cooldown after closed losing positions.
  it('blocks entries during the configured consecutive-loss cooldown', () => {
    const originalDailyCap = traderConfig.MAX_TRADES_PER_DAY;
    const originalSymbolCap = traderConfig.MAX_TRADES_PER_SYMBOL_PER_DAY;
    traderConfig.MAX_TRADES_PER_DAY = 5;
    traderConfig.MAX_TRADES_PER_SYMBOL_PER_DAY = 5;
    try {
      const closedAt = new Date(Date.now() - 60_000).toISOString();
      const trade = (positionId: string) => ({ id: positionId, positionId, symbol: 'BTCUSD', side: 'buy' as const,
        quantity: 1, entryPrice: 100, exitPrice: 95, fees: 0, slippage: 0, realizedPnl: -5,
        executionVersion: 'test', openedAt: closedAt, closedAt, maeR: -1, mfeR: 0 });
      const account = { accountId: 'cooldown-test', cash: 99_985, trades: ['loss-1', 'loss-2', 'loss-3'].map(trade),
        positions: ['loss-1', 'loss-2', 'loss-3'].map((id) => ({ id, symbol: 'BTCUSD', assetId: 'BTCUSD', side: 'buy' as const,
          quantity: 0, entryPrice: 100, entryFee: 0, status: 'closed' as const, openedAt: closedAt, closedAt })) } as unknown as PaperAccountState;
      const result = evaluatePaperEntryRiskGate({
        account, plan, entryPrice: 100, timestampMs: Date.now(), timeframe: '15m', markPrices: {},
      });
      expect(result.reason).toContain('Consecutive-loss lockout active');
    } finally {
      traderConfig.MAX_TRADES_PER_DAY = originalDailyCap;
      traderConfig.MAX_TRADES_PER_SYMBOL_PER_DAY = originalSymbolCap;
    }
  });

  it('keeps cost sensitivity reproducible and records higher costs', () => {
    const input: Parameters<typeof evaluateCostSensitivity>[0] = {
      symbol: 'BTCUSD', timeframe: '15m', candles: [bar(900), bar(1800, { open: 101, high: 105, low: 101, close: 104 }), bar(2700, { open: 104, high: 112, low: 103, close: 111 })],
      datasetId: 'fixture-v1', shadowMode: false, plansAt: (history: Candle[]) => history.length === 1 ? [plan] : [],
      gate: () => ({ approved: true, quantity: 1 }), config: { feeRate: 0.001, slippageRate: 0.0005 },
    };
    const results = evaluateCostSensitivity(input);
    expect(results.doubledFees.configHash).not.toBe(results.base.configHash);
    expect(results.doubledFees.trades[0]!.pnlAfterCosts).toBeLessThan(results.base.trades[0]!.pnlAfterCosts);
    expect(results.doubledSlippage.trades[0]!.slippage).toBeGreaterThan(results.base.trades[0]!.slippage);
  });

  it('applies the supported paper risk gate by default instead of accepting every replay entry', () => {
    const second = { ...plan, id: 'second-plan' };
    const result = replayClosedCandles({
      symbol: 'BTCUSD', timeframe: '15m', candles: [bar(900), bar(1800), bar(2700, { open: 101, high: 105, low: 101, close: 104 })],
      datasetId: 'default-gate', shadowMode: false,
      plansAt: (_history, index) => index === 0 ? [plan, second] : [],
    });
    expect(result.finalPlans.filter((candidate) => candidate.status === 'OPEN')).toHaveLength(1);
    expect(result.trades).toHaveLength(0);
  });

  it('rejects nonchronological candles and builds strictly ordered walk-forward folds', () => {
    expect(() => replayClosedCandles({ symbol: 'BTCUSD', timeframe: '15m', candles: [bar(2), bar(1)], datasetId: 'bad' })).toThrow('strictly chronological');
    const folds = walkForward({ observations: Array.from({ length: 10 }, (_, index) => index), trainSize: 4, validationSize: 2, testSize: 2 });
    expect(folds).toEqual([{ train: [0, 1, 2, 3], validation: [4, 5], test: [6, 7] }, { train: [2, 3, 4, 5], validation: [6, 7], test: [8, 9] }]);
  });
});
