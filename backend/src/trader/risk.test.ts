// Validates stop-based equal-risk sizing, caps, and drawdown using marked equity.
import { describe, expect, it } from 'vitest';
import { calculatePositionSize, estimateOpenLongStopRisk, evaluatePaperEntryRiskGate, isLossStreakCooldownActive, markToMarket } from './risk';
import { riskIntelligenceEngine } from '../engines/risk-engine';

describe('Trader Desk risk calculations', () => {
  it('risks the same cash amount across narrow and wide stops when uncapped', () => {
    const narrow = calculatePositionSize({ equity: 100_000, entry: 10, invalidation: 9.5, cash: 100_000, grossExposure: 0, symbolExposure: 0 });
    const wide = calculatePositionSize({ equity: 100_000, entry: 10, invalidation: 8, cash: 100_000, grossExposure: 0, symbolExposure: 0 });
    expect(narrow.quantity * narrow.perUnitRisk).toBeCloseTo(500);
    expect(wide.quantity * wide.perUnitRisk).toBeCloseTo(500);
  });

  // Backtest risk overrides change only the requested run's stop-based sizing.
  it('uses a per-run risk percentage without changing account defaults', () => {
    const base = { equity: 100_000, entry: 100, invalidation: 90, cash: 100_000, grossExposure: 0, symbolExposure: 0 };
    const halfPercent = calculatePositionSize({ ...base, riskPercent: 0.5 });
    const onePercent = calculatePositionSize({ ...base, riskPercent: 1 });
    expect(halfPercent.riskCash).toBe(500);
    expect(onePercent.riskCash).toBe(1_000);
    expect(onePercent.quantity).toBeCloseTo(halfPercent.quantity * 2);
  });

  it('caps position size by available cash and exposure headroom', () => {
    const cashCapped = calculatePositionSize({ equity: 100_000, entry: 100, invalidation: 95, cash: 500, grossExposure: 0, symbolExposure: 0 });
    expect(cashCapped.accepted).toBe(true);
    expect(cashCapped.quantity * 100).toBeLessThan(500);
    const exposureCapped = calculatePositionSize({ equity: 100_000, entry: 100, invalidation: 99, cash: 100_000, grossExposure: 50_000, symbolExposure: 0 });
    expect(exposureCapped.accepted).toBe(false);
  });

  it('sizes new risk and portfolio heat after entry and stop-exit costs', () => {
    const costs = { feeRate: 0.01, slippageRate: 0.02 };
    const sizing = calculatePositionSize({
      equity: 100_000, entry: 100, invalidation: 90, cash: 100_000, grossExposure: 0, symbolExposure: 0,
      ...costs,
    });
    const entryFill = 100 * (1 + costs.slippageRate);
    const stopFill = 90 * (1 - costs.slippageRate);
    const roundTripLoss = entryFill * (1 + costs.feeRate) - stopFill * (1 - costs.feeRate);

    expect(sizing.accepted).toBe(true);
    expect(sizing.perUnitRisk).toBeCloseTo(roundTripLoss);
    expect(sizing.perUnitRisk).toBeGreaterThan(10);
    expect(sizing.quantity * sizing.perUnitRisk).toBeCloseTo(sizing.riskCash);
    expect(estimateOpenLongStopRisk({ entryPrice: entryFill, stopLoss: 90, quantity: 1 }, costs))
      .toBeCloseTo(entryFill - stopFill * (1 - costs.feeRate));
  });

  it('uses the supplied fee and slippage rates for both stop risk and cash affordability', () => {
    const base = { equity: 100_000, entry: 100, invalidation: 50, cash: 100, grossExposure: 0, symbolExposure: 0 };
    const lowCost = calculatePositionSize({ ...base, feeRate: 0.001, slippageRate: 0.001 });
    const highCost = calculatePositionSize({ ...base, feeRate: 0.1, slippageRate: 0.1 });

    expect(lowCost.accepted).toBe(true);
    expect(highCost.accepted).toBe(true);
    expect(highCost.perUnitRisk).toBeGreaterThan(lowCost.perUnitRisk);
    expect(highCost.quantity).toBeLessThan(lowCost.quantity);
    expect(lowCost.quantity * base.entry * (1 + 0.001) * (1 + 0.001)).toBeLessThanOrEqual(base.cash);
    expect(highCost.quantity * base.entry * (1 + 0.1) * (1 + 0.1)).toBeLessThanOrEqual(base.cash);
  });

  it('rejects a zero stop distance', () => {
    const result = calculatePositionSize({ equity: 100_000, entry: 100, invalidation: 100, cash: 100_000, grossExposure: 0, symbolExposure: 0 });
    expect(result.accepted).toBe(false);
    expect(result.reason).toContain('Invalid stop distance');
  });

  it.each([
    ['non-finite equity', { equity: Number.NaN }],
    ['negative cash', { cash: -1 }],
    ['missing exposure input', { grossExposure: Number.NaN }],
    ['negative exposure', { symbolExposure: -1 }],
    ['wrong-side stop', { invalidation: 101 }],
    ['missing price', { entry: undefined as unknown as number }],
    ['zero price', { entry: 0 }],
    ['infinite price', { entry: Number.POSITIVE_INFINITY }],
    ['extreme price overflow', { entry: Number.MAX_VALUE, invalidation: Number.MAX_VALUE / 2 }],
  ])('fails closed for %s', (_label, overrides) => {
    const result = calculatePositionSize({
      equity: 100_000, entry: 100, invalidation: 90, cash: 100_000, grossExposure: 0, symbolExposure: 0,
      ...overrides,
    });
    expect(result.accepted).toBe(false);
    expect(result.quantity).toBe(0);
  });

  it('includes unrealized losses in mark-to-market drawdown', () => {
    const snapshot = markToMarket({
      accountId: 'a', cash: 95_000, positions: [{
        id: 'p', symbol: 'BTCUSD', assetId: 'BTCUSD', side: 'buy', quantity: 50, entryPrice: 100,
        entryFee: 0, status: 'open', openedAt: new Date(0).toISOString(),
      }], trades: [],
    }, { BTCUSD: 80 });
    expect(snapshot.equity).toBe(99_000);
    expect(snapshot.unrealizedPnl).toBe(-1_000);
    expect(snapshot.drawdownPct).toBeCloseTo(1);
  });

  // Replay deposits use their own baseline for mark-to-market drawdown calculations.
  it('uses the supplied starting equity for drawdown', () => {
    const snapshot = markToMarket({ accountId: 'replay', cash: 9_000, positions: [], trades: [] }, {}, 10_000);
    expect(snapshot.equity).toBe(9_000);
    expect(snapshot.drawdownPct).toBeCloseTo(10);
  });

  it('marks missing, zero, and non-finite position prices as incomplete risk inputs', () => {
    const account = {
      accountId: 'a', cash: 9_000, positions: [{
        id: 'p', symbol: 'BTCUSD', assetId: 'BTCUSD', side: 'buy' as const, quantity: 10, entryPrice: 100,
        entryFee: 0, status: 'open' as const, openedAt: new Date(0).toISOString(),
      }], trades: [],
    };

    expect(markToMarket(account, {}).missingMarkSymbols).toEqual(['BTCUSD']);
    expect(markToMarket(account, { BTCUSD: 0 }).missingMarkSymbols).toEqual(['BTCUSD']);
    expect(markToMarket(account, { BTCUSD: Number.POSITIVE_INFINITY }).missingMarkSymbols).toEqual(['BTCUSD']);
    expect(markToMarket(account, { BTCUSD: 80 }).missingMarkSymbols).toEqual([]);
  });

  it('blocks new paper risk when any existing position lacks a fresh mark', () => {
    const account = {
      accountId: 'a',
      cash: 9_000,
      positions: [{
        id: 'existing-position', symbol: 'ETHUSD', assetId: 'ETHUSD', side: 'buy' as const,
        quantity: 1, entryPrice: 100, entryFee: 0, status: 'open' as const,
        openedAt: new Date(0).toISOString(),
      }],
      trades: [],
    };
    const plan = {
      id: 'new-plan', symbol: 'BTCUSD', side: 'long' as const,
      invalidation: 90, targets: [{ price: 120 }], minRR: 2,
    };

    const result = evaluatePaperEntryRiskGate({
      account, plan, entryPrice: 100, timestampMs: Date.parse('2026-12-26T00:00:00Z'),
      timeframe: '15m', markPrices: { BTCUSD: 100 },
    });

    expect(result.approved).toBe(false);
    expect(result.quantity).toBe(0);
    expect(result.reason).toContain('fresh mark');
    expect(result.reason).toContain('ETHUSD');
  });

  it('blocks new paper risk when an existing position has a zero or non-finite mark', () => {
    const account = {
      accountId: 'a',
      cash: 9_000,
      positions: [{
        id: 'existing-position', symbol: 'ETHUSD', assetId: 'ETHUSD', side: 'buy' as const,
        quantity: 1, entryPrice: 100, entryFee: 0, status: 'open' as const,
        openedAt: new Date(0).toISOString(),
      }],
      trades: [],
    };
    const plan = {
      id: 'new-plan', symbol: 'BTCUSD', side: 'long' as const,
      invalidation: 90, targets: [{ price: 120 }], minRR: 2,
    };

    for (const invalidMark of [0, Number.NaN, Number.POSITIVE_INFINITY]) {
      const result = evaluatePaperEntryRiskGate({
        account, plan, entryPrice: 100, timestampMs: Date.parse('2026-12-26T00:00:00Z'),
        timeframe: '15m', markPrices: { BTCUSD: 100, ETHUSD: invalidMark },
      });
      expect(result.approved).toBe(false);
      expect(result.quantity).toBe(0);
      expect(result.reason).toContain('fresh mark');
    }
  });

  it('starts a cooldown after the configured consecutive closed-position losses', () => {
    const trades = [
      { id: 't1', positionId: 'p1', symbol: 'BTCUSD', side: 'buy' as const, quantity: 1, entryPrice: 100, exitPrice: 99, fees: 0, entryFee: 0, exitFee: 0, slippage: 0, entrySlippage: 0, exitSlippage: 0, realizedPnl: -1, executionVersion: 'test', engineVersions: {}, exitReason: 'stop', openedAt: '2026-01-01T00:00:00Z', closedAt: '2026-01-01T00:00:00Z', maeR: null, mfeR: null },
      { id: 't2', positionId: 'p2', symbol: 'BTCUSD', side: 'buy' as const, quantity: 1, entryPrice: 100, exitPrice: 99, fees: 0, entryFee: 0, exitFee: 0, slippage: 0, entrySlippage: 0, exitSlippage: 0, realizedPnl: -1, executionVersion: 'test', engineVersions: {}, exitReason: 'stop', openedAt: '2026-01-01T00:15:00Z', closedAt: '2026-01-01T00:15:00Z', maeR: null, mfeR: null },
    ];
    const input = { trades, closedPositionIds: new Set(['p1', 'p2']), asOfMs: Date.parse('2026-01-01T00:30:00Z'), timeframe: '15m' as const, limit: 2, cooldownBars: 2 };
    expect(isLossStreakCooldownActive(input)).toBe(true);
    expect(isLossStreakCooldownActive({ ...input, asOfMs: Date.parse('2026-01-01T00:45:00Z') })).toBe(false);
  });

  it('does not count partial, future, or wins preceding the current losing streak', () => {
    const trade = (id: string, positionId: string, realizedPnl: number, closedAt: string) => ({
      id, positionId, symbol: 'BTCUSD', side: 'buy' as const, quantity: 1, entryPrice: 100, exitPrice: 99,
      fees: 0, entryFee: 0, exitFee: 0, slippage: 0, entrySlippage: 0, exitSlippage: 0, realizedPnl, executionVersion: 'test', engineVersions: {}, exitReason: 'stop', openedAt: closedAt, closedAt, maeR: null, mfeR: null,
    });
    const trades = [
      trade('old-loss', 'p1', -1, '2026-01-01T00:00:00Z'),
      trade('win', 'p2', 1, '2026-01-01T00:15:00Z'),
      trade('latest-loss', 'p3', -1, '2026-01-01T00:30:00Z'),
      trade('future-loss', 'p4', -1, '2026-01-01T01:00:00Z'),
    ];
    expect(isLossStreakCooldownActive({ trades, closedPositionIds: new Set(['p1', 'p2', 'p3', 'p4']), asOfMs: Date.parse('2026-01-01T00:45:00Z'), timeframe: '15m', limit: 2, cooldownBars: 2 })).toBe(false);
    expect(isLossStreakCooldownActive({ trades: trades.slice(2, 3), closedPositionIds: new Set(), asOfMs: Date.parse('2026-01-01T00:45:00Z'), timeframe: '15m', limit: 1, cooldownBars: 2 })).toBe(false);
  });

  it('blocks a new proposal when the configured weekly loss stop is reached', () => {
    const result = riskIntelligenceEngine.analyze({
      inputContextId: 'weekly-stop', symbol: 'BTCUSD', timeframe: '1h', candles: [],
      risk: {
        trade: { size: 1, entryPrice: 100, stopLossPrice: 90, takeProfitPrice: 120, portfolioValue: 1_000 },
        state: { currentDailyPnL: 0, currentWeeklyPnL: -0.06, currentDrawdown: 0, currentExposure: 0, currentLeverage: 0 },
        limits: { maxDailyLoss: -0.02, maxWeeklyLoss: -0.05, maxDrawdown: -0.2, maxPortfolioExposure: 0.5, maxLeverage: 1, minRiskReward: 2 },
        ruleVersion: 'test',
      },
    });
    expect(result.result.approved).toBe(false);
    expect(result.result.violatedRules).toContain('Weekly loss limit reached');
  });
});
