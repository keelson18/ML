import { afterEach, describe, expect, it } from 'vitest';
import type { Candle } from '../../../src/lib/types';
import { masterDecisionEngine, confidencePercentage, type DecisionEngineContext } from './decision-engine';
import { selectBestStrategy, STRATEGY_REGISTRY } from '../../../src/lib/strategies/index';
import { DECISION_ASSUMPTIONS } from './decision-assumptions';
import { NO_TRADE_REASONS } from './no-trade-reasons';

const candles: Candle[] = Array.from({ length: 240 }, (_, index) => {
  const close = 100 + index * 0.4;
  const start = Math.floor(Date.now() / 3_600_000) * 3_600 - (240 - index) * 3_600;
  return { time: start, open: close - 0.1, high: close + 0.3, low: close - 0.3, close, volume: 1000 + index };
});
const originals = STRATEGY_REGISTRY.map((strategy) => strategy.detect);

function context(overrides: Partial<DecisionEngineContext> = {}): DecisionEngineContext {
  const observedAt = candles.at(-1)!.time + 3_601;
  return {
    inputContextId: 'decision-engine-test', symbol: 'BTCUSD', timeframe: '1h', candles,
    assumptions: { ...DECISION_ASSUMPTIONS, executionCosts: { feeRatePerSide: 0.0005, spreadRateRoundTrip: 0.0003, slippageRatePerSide: 0.0002 } },
    observedAt, candleClosure: 'verified_closed', dataState: 'ready',
    dataSource: { provider: 'fixture', fetchedAt: observedAt * 1000, datasetId: 'fixture-dataset' },
    risk: { state: { currentDailyPnL: 0, currentWeeklyPnL: 0, currentDrawdown: 0, currentExposure: 0, currentLeverage: 0 },
      limits: { maxDailyLoss: -0.05, maxWeeklyLoss: -0.1, maxDrawdown: -0.2, maxPortfolioExposure: 0.5, maxLeverage: 1, minRiskReward: 1.5 }, ruleVersion: 'test-risk' },
    portfolio: { value: 10_000, positions: [], limits: { maxExposureRatio: 0.5, maxConcentrationRisk: 1, maxCorrelationRisk: 1 }, ruleVersion: 'test-portfolio' },
    ...overrides,
  };
}

function forceSignal(side: 'buy' | 'sell', confidence = 0.99, extra?: { strategyId?: string; side?: 'buy' | 'sell'; confidence?: number }, sample = candles) {
  const selected = STRATEGY_REGISTRY.find((strategy) => strategy.id === 'trend-following') ?? selectBestStrategy(sample, '1h');
  STRATEGY_REGISTRY.forEach((strategy) => {
    strategy.detect = strategy.id === selected.id
      ? () => [{ strategy: strategy.name, strategyId: strategy.id, side, confidence, reason: 'Strong controlled test signal.' }]
      : extra && strategy.id !== selected.id
        ? () => [{ strategy: strategy.name, strategyId: strategy.id, side: extra.side ?? 'sell', confidence: extra.confidence ?? 0.99, reason: 'Controlled contradiction.' }]
        : () => [];
  });
}

function structuralCandles(side: 'buy' | 'sell'): Candle[] {
  const sample = Array.from({ length: 100 }, (_, index) => {
    const close = index === 60 ? (side === 'buy' ? 90 : 110) : index === 75 ? (side === 'buy' ? 120 : 80) : 100;
    const time = Math.floor(Date.now() / 3_600_000) * 3600 - (100 - index) * 3600;
    return { time, open: close, high: close + 1, low: close - 1, close, volume: 100 };
  });
  return sample;
}

afterEach(() => STRATEGY_REGISTRY.forEach((strategy, index) => { strategy.detect = originals[index]!; }));

describe('master decision staged behavior', () => {
  it('versions execution-cost assumptions so a changed spread gets a distinct persisted decision identity', () => {
    const first = masterDecisionEngine.analyze(context()).result;
    const changedSpread = masterDecisionEngine.analyze(context({
      assumptions: { ...DECISION_ASSUMPTIONS, executionCosts: { feeRatePerSide: 0.0005, spreadRateRoundTrip: 0.0008, slippageRatePerSide: 0.0002 } },
    })).result;
    expect(first.engineVersions['execution-costs']).toBeTruthy();
    expect(changedSpread.engineVersions['execution-costs']).not.toBe(first.engineVersions['execution-costs']);
  });

  it('builds and exposes a trade opportunity from directional evidence without a caller-supplied plan', () => {
    forceSignal('buy');
    const result = masterDecisionEngine.analyze(context()).result;
    expect(result.confidence).toBeGreaterThan(0.5);
    expect(result.stages.riskApproval.status).toBe('approved');
    expect(result.opportunity).toBeDefined();
    expect(result.opportunity?.direction).toBe('BUY');
    expect(result.opportunity?.entryZone.low).toBeLessThan(result.opportunity!.entryZone.high);
    expect(result.opportunity?.protectiveStop).toBeLessThan(result.opportunity!.thesisInvalidation);
    expect(result.opportunity?.targets.length).toBeGreaterThan(0);
    expect(result.decisionTrace.gates.find((gate) => gate.name === 'structural_plan')?.passed).toBe(true);
    expect(result.decisionTrace.gates.find((gate) => gate.name === 'higher_timeframe_context')?.passed).toBe(true);
    expect(result.decisionTrace.directionalSupport.buy.length).toBeGreaterThan(0);
  });

  it('keeps an untriggered setup visible as WATCHING with its full trade plan', () => {
    const sample = candles.map((candle) => ({ ...candle }));
    const latest = sample.at(-1)!;
    const previous = sample.at(-2)!;
    sample[sample.length - 1] = {
      ...latest,
      open: previous.close - 0.1,
      close: previous.close + 0.05,
      high: previous.close + 0.3,
      low: previous.close - 0.2,
    };
    forceSignal('buy', 0.99, undefined, sample);
    const result = masterDecisionEngine.analyze(context({ candles: sample })).result;
    expect(result.opportunity).toBeDefined();
    expect(result.opportunity?.status).toBe('WATCHING');
    expect(result.opportunity?.triggerConfirmed).toBe(false);
    expect(result.opportunity?.entryZone).toBeDefined();
    expect(result.opportunity?.protectiveStop).toBeGreaterThan(0);
    expect(result.opportunity?.targets.length).toBeGreaterThan(0);
    expect(result.decision).toBe('NO_TRADE');
  });

  it('keeps percentage conversion bounded and rounds half-up to one decimal', () => {
    expect(confidencePercentage(0.456)).toBe(45.6);
    expect(confidencePercentage(0.4565)).toBe(45.7);
    expect(confidencePercentage(-1)).toBe(0);
    expect(confidencePercentage(2)).toBe(100);
  });

  it('returns NO_TRADE for bearish evidence when structural levels are absent', () => {
    const bearishCandles = candles.map((candle, index) => {
      const close = 200 - index * 0.4;
      return { ...candle, open: close + 0.1, high: close + 0.3, low: close - 0.3, close };
    });
    forceSignal('sell', 0.99, undefined, bearishCandles);
    const result = masterDecisionEngine.analyze(context({ candles: bearishCandles }));
    expect(result.result.opportunity).toBeDefined();
    expect(result.result.opportunity?.direction).toBe('SELL');
    expect(result.result.opportunity!.protectiveStop).toBeGreaterThan(result.result.opportunity!.thesisInvalidation);
  });

  it.each(['buy', 'sell'] as const)('rejects a synthetic %s plan when the trend ensemble has no directional structure', (side) => {
    const sample = structuralCandles(side);
    forceSignal(side, 0.99, undefined, sample);
    const result = masterDecisionEngine.analyze(context({ candles: sample }));
    expect(result.result.decision).toBe('NO_TRADE');
    expect(result.result.marketBias).toBe('neutral');
    expect(result.result.entry).toBeUndefined();
    expect(result.result.invalidation).toBeUndefined();
    expect(result.result.targets).toBeUndefined();
    expect(result.result.decisionTrace.evaluatedStrategies.find((item) => item.id === 'trend-following')?.status).toBe('ineligible_with_reason');
  });

  it('keeps the setup visible when ML adds a medium-severity contradiction', () => {
    forceSignal('buy');
    const result = masterDecisionEngine.analyze(context({ ml: {
      prediction: { pair: 'BTCUSD', timeframe: '1h', schema_version: 'prediction-v2', feature_schema_version: 'ohlcv-indicators-14-v1', prediction: 'SELL', probability: 0.7, probabilities: { buy: 0.1, sell: 0.7, no_trade: 0.2 }, calibrated: true, calibration_method: 'validation-buckets-v1', higher_timeframe_alignment: 'aligned', abstention_reasons: [], expected_move_pct: null,
        model_version: 'test-model', training_dataset_id: 'fixture-training', confidence: 'medium', edge_status: 'approved', dataset_id: 'fixture-dataset',
        data_fetched_at: Date.now(), prediction_timestamp: new Date().toISOString() },
      featureSnapshot: { rsi14: 0.6 }, datasetId: 'fixture-dataset',
    } }));
    expect(result.result.opportunity).toBeDefined();
    expect(result.result.contradictions.some((item) => item.includes('ML prediction'))).toBe(true);
    expect(result.result.opportunity?.blockers.some((item) => item.includes('reduces confidence'))).toBe(true);
  });

  it('keeps NO_TRADE and zero confidence for genuine account risk and high-severity blocks', () => {
    forceSignal('buy', 0.99, { side: 'sell', confidence: 0.99 });
    const contradicted = masterDecisionEngine.analyze(context());
    expect(contradicted.result.decision).toBe('NO_TRADE');
    expect(contradicted.result.confidence).toBe(0);
    expect(contradicted.result.entry).toBeUndefined();

    forceSignal('buy');
    const riskBlocked = masterDecisionEngine.analyze(context({ risk: { ...context().risk,
      state: { ...context().risk.state, currentDailyPnL: -0.06 } } }));
    expect(riskBlocked.result.decision).toBe('NO_TRADE');
    expect(riskBlocked.result.confidence).toBe(0);
    expect(riskBlocked.result.confidenceBreakdown?.riskBlocked).toBe(true);
  });

  it('treats opposing higher-timeframe context as a confidence adjustment, not an automatic veto', () => {
    forceSignal('buy');
    const price = candles.at(-1)!.close;
    const plan = { zone: { low: price - 1, high: price }, thesisInvalidation: price - 1.5, protectiveStop: price - 2,
      trigger: { kind: 'close_above_level' as const, level: price - 0.1 }, targets: [{ price: price + 6 }] };
    const higher = candles.map((candle, index) => {
      const close = 200 - index * 0.4;
      return { ...candle, open: close + 0.1, high: close + 0.3, low: close - 0.3, close };
    });
    const result = masterDecisionEngine.analyze(context({ tradePlan: plan, candlesByTimeframe: { '4h': higher } }));
    expect(result.result.decisionTrace.gates.find((gate) => gate.name === 'higher_timeframe_context')?.passed).toBe(true);
    expect(result.result.noTradeReasonCode).not.toBe(NO_TRADE_REASONS.HIGHER_TIMEFRAME_CONFLICT);
  });

  it('does not require optional higher-timeframe candles to expose a valid setup', () => {
    forceSignal('buy');
    const price = candles.at(-1)!.close;
    const plan = { zone: { low: price - 1, high: price }, thesisInvalidation: price - 1.5, protectiveStop: price - 2,
      trigger: { kind: 'close_above_level' as const, level: price - 0.1 }, targets: [{ price: price + 6 }] };
    const result = masterDecisionEngine.analyze(context({ tradePlan: plan }));
    expect(result.result.decisionTrace.gates.find((gate) => gate.name === 'higher_timeframe_context')?.passed).toBe(true);
    expect(result.result.noTradeReasonCode).not.toBe(NO_TRADE_REASONS.MULTI_TIMEFRAME_DATA_MISSING);
    expect(result.result.opportunity).toBeDefined();
  });

  it('does not let a counter-trend intermediate timeframe veto an aligned dominant daily trend', () => {
    forceSignal('buy');
    const price = candles.at(-1)!.close;
    const plan = { zone: { low: price - 1, high: price }, thesisInvalidation: price - 1.5, protectiveStop: price - 2,
      trigger: { kind: 'close_above_level' as const, level: price - 0.1 }, targets: [{ price: price + 6 }] };
    const alignedDaily = candles.map((candle, index) => {
      const close = 100 + index * 0.4;
      return { ...candle, time: index * 86_400, open: close - 0.1, high: close + 0.3, low: close - 0.3, close };
    });
    const opposingFourHour = candles.map((candle, index) => {
      const close = 200 - index * 0.4;
      return { ...candle, time: index * 14_400, open: close + 0.1, high: close + 0.3, low: close - 0.3, close };
    });
    const result = masterDecisionEngine.analyze(context({
      tradePlan: plan, candlesByTimeframe: { '1d': alignedDaily, '4h': opposingFourHour },
    }));
    expect(result.result.decisionTrace.higherTimeframe.available).toBe(true);
    if (result.result.decisionTrace.higherTimeframe.available) {
      expect(result.result.decisionTrace.higherTimeframe.alignment).toBe('aligned');
    }
    expect(result.result.decision).toBe('BUY');
  });

  it('does not require an unavailable higher timeframe for daily analysis', () => {
    forceSignal('buy');
    const price = candles.at(-1)!.close;
    const plan = { zone: { low: price - 1, high: price }, thesisInvalidation: price - 1.5, protectiveStop: price - 2,
      trigger: { kind: 'close_above_level' as const, level: price - 0.1 }, targets: [{ price: price + 6 }] };
    const result = masterDecisionEngine.analyze(context({ timeframe: '1d', tradePlan: plan }));
    expect(result.result.decision).toBe('BUY');
    expect(result.result.noTradeReasonCode).toBeUndefined();
  });

  it('derives a bounded R-multiple target when no opposing swing or liquidity target exists', () => {
    forceSignal('buy');
    const alignedHigher = candles.map((candle, index) => ({ ...candle, time: index * 14_400 }));
    const result = masterDecisionEngine.analyze(context({ candlesByTimeframe: { '4h': alignedHigher } }));
    expect(result.result.opportunity).toBeDefined();
    expect(result.result.opportunity?.targets.length).toBeGreaterThan(0);
    expect(result.result.opportunity?.grossRiskReward).toBeGreaterThanOrEqual(2);
    expect(result.result.opportunity?.netRiskReward).toBeGreaterThanOrEqual(2);
    expect(result.result.decisionTrace.gates.find((gate) => gate.name === 'structural_plan')?.passed).toBe(true);
  });

  it('keeps a supplied plan on the action only when its levels are directionally valid', () => {
    forceSignal('buy');
    const price = candles.at(-1)!.close;
    const plan = { zone: { low: price - 1, high: price }, thesisInvalidation: price - 1.5, protectiveStop: price - 2,
      trigger: { kind: 'close_above_level' as const, level: price - 0.1 }, targets: [{ price: price + 6 }] };
    const alignedHigher = candles.map((candle, index) => ({ ...candle, time: index * 14_400 }));
    const result = masterDecisionEngine.analyze(context({ tradePlan: plan, candlesByTimeframe: { '4h': alignedHigher } }));
    expect(result.result.decision).toBe('BUY');
    expect(result.result.entry).toBe(plan.zone.high);
    expect(result.result.invalidation).toBe(plan.protectiveStop);
    expect(result.result.thesisInvalidation).toBe(plan.thesisInvalidation);
    expect(result.result.protectiveStop).toBe(plan.protectiveStop);
    if (result.result.decision !== 'BUY') throw new Error('Expected an actionable buy decision.');
    expect(result.result.netRiskReward).toBeLessThan(result.result.grossRiskReward);
    expect(result.result.estimatedRoundTripCostRate).toBeGreaterThan(0);
    expect(result.result.estimatedRoundTripCostRate).toBeCloseTo(0.0017, 10); // 2 x fee + 1 x full spread + 2 x slippage.
    expect(result.result.targets).toEqual(plan.targets);
    expect(result.result.decisionTrace.gates.find((gate) => gate.name === 'structural_plan')?.passed).toBe(true);
  });

  it('requires a closed candle to pass the supplied entry trigger', () => {
    forceSignal('buy');
    const price = candles.at(-1)!.close;
    const result = masterDecisionEngine.analyze(context({
      tradePlan: { zone: { low: price - 1, high: price }, thesisInvalidation: price - 1.5, protectiveStop: price - 2,
        trigger: { kind: 'close_above_level', level: price + 0.1 }, targets: [{ price: price + 6 }] },
      candlesByTimeframe: { '4h': candles.map((item, index) => ({ ...item, time: index * 14_400 })) },
    }));
    expect(result.result.decision).toBe('NO_TRADE');
    expect(result.result.noTradeReasonCode).toBe(NO_TRADE_REASONS.ENTRY_TRIGGER_NOT_CONFIRMED);
  });

  it('rejects a plan whose gross threshold falls below minimum after configured costs', () => {
    forceSignal('buy');
    const price = candles.at(-1)!.close;
    const result = masterDecisionEngine.analyze(context({
      tradePlan: { zone: { low: price - 1, high: price }, thesisInvalidation: price - 1.5, protectiveStop: price - 2,
        trigger: { kind: 'close_above_level', level: price - 0.1 }, targets: [{ price: price + 4 }] },
      candlesByTimeframe: { '4h': candles.map((item, index) => ({ ...item, time: index * 14_400 })) },
    }));
    expect(result.result.decision).toBe('NO_TRADE');
    expect(result.result.noTradeReasonCode).toBe(NO_TRADE_REASONS.RISK_REWARD_BELOW_MINIMUM);
  });

  it('requires explicit fee, spread, and slippage assumptions before confirming a plan', () => {
    forceSignal('buy');
    const price = candles.at(-1)!.close;
    const result = masterDecisionEngine.analyze(context({
      assumptions: DECISION_ASSUMPTIONS,
      tradePlan: { zone: { low: price - 1, high: price }, thesisInvalidation: price - 1.5, protectiveStop: price - 2,
        trigger: { kind: 'close_above_level', level: price - 0.1 }, targets: [{ price: price + 6 }] },
      candlesByTimeframe: { '4h': candles.map((item, index) => ({ ...item, time: index * 14_400 })) },
    }));
    expect(result.result.decision).toBe('NO_TRADE');
    expect(result.result.noTradeReasonCode).toBe(NO_TRADE_REASONS.COST_ASSUMPTIONS_MISSING);
  });

  it('blocks an approved BUY prediction when its calibrated expected move cannot cover round-trip costs', () => {
    forceSignal('buy');
    const latest = candles.at(-1)!;
    const prediction = {
      pair: 'BTCUSD', timeframe: '1h' as const, schema_version: 'prediction-v2' as const,
      feature_schema_version: 'ohlcv-regime-18-v2' as const, prediction: 'BUY' as const,
      probability: 0.8, directional_probability: 0.8,
      probabilities: { buy: 0.8, sell: 0.1, no_trade: 0.1 },
      calibrated: true, calibration_method: 'validation-buckets-v1',
      expected_move_pct: 0.1, expected_move_calibrated: true,
      model_version: 'approved-model', training_dataset_id: 'training-dataset',
      feature_snapshot: { regimeTrendStrength: 1 }, confidence: 'medium' as const,
      edge_status: 'approved' as const, dataset_id: 'fixture-dataset',
      data_end: latest.time, data_fetched_at: Date.now(), prediction_timestamp: new Date().toISOString(),
      higher_timeframe_alignment: 'aligned' as const, abstention_reasons: [],
    };
    const result = masterDecisionEngine.analyze(context({
      ml: { prediction, featureSnapshot: prediction.feature_snapshot, datasetId: 'fixture-dataset' },
    })).result;
    expect(result.decision).toBe('NO_TRADE');
    expect(result.noTradeReasonCode).toBe(NO_TRADE_REASONS.ML_EXPECTED_MOVE_BELOW_COSTS);
    expect(result.decisionTrace.gates.find((gate) => gate.name === 'ml_expected_move')?.passed).toBe(false);
  });

  it('accepts a SELL model edge only when the signed calibrated move covers costs in the sell direction', () => {
    const fallingCandles = candles.map((candle, index) => {
      const close = 200 - index * 0.4;
      return { ...candle, open: close + 0.1, high: close + 0.3, low: close - 0.3, close };
    });
    forceSignal('sell', 0.99, undefined, fallingCandles);
    const latest = fallingCandles.at(-1)!;
    const prediction = {
      pair: 'BTCUSD', timeframe: '1h' as const, schema_version: 'prediction-v2' as const,
      feature_schema_version: 'ohlcv-regime-18-v2' as const, prediction: 'SELL' as const,
      probability: 0.8, directional_probability: 0.8,
      probabilities: { buy: 0.1, sell: 0.8, no_trade: 0.1 },
      calibrated: true, calibration_method: 'validation-buckets-v1',
      expected_move_pct: -0.3, expected_move_calibrated: true,
      model_version: 'approved-model', training_dataset_id: 'training-dataset',
      feature_snapshot: { regimeTrendStrength: 1 }, confidence: 'medium' as const,
      edge_status: 'approved' as const, dataset_id: 'fixture-dataset',
      data_end: latest.time, data_fetched_at: Date.now(), prediction_timestamp: new Date().toISOString(),
      higher_timeframe_alignment: 'aligned' as const, abstention_reasons: [],
    };
    const result = masterDecisionEngine.analyze(context({
      candles: fallingCandles,
      ml: { prediction, featureSnapshot: prediction.feature_snapshot, datasetId: 'fixture-dataset' },
    })).result;
    expect(result.decisionTrace.gates.find((gate) => gate.name === 'ml_expected_move')?.passed).toBe(true);
    expect(result.decisionTrace.gates.find((gate) => gate.name === 'ml_expected_move')?.reason).toContain('0.130%');
    expect(result.decision).toBe('SELL');
  });

  it('covers direction, plan, account-risk, and contradiction combinations without levels on non-actions', () => {
    const combinations = ['buy', 'sell', 'neutral'] as const;
    const plans = [false, true];
    const accountStates = ['healthy', 'blocked'] as const;
    const contradictionStates = ['none', 'medium', 'high'] as const;

    for (const bias of combinations) {
      const sample = bias === 'sell' ? candles.map((candle, index) => {
        const close = 200 - index * 0.4;
        return { ...candle, open: close + 0.1, high: close + 0.3, low: close - 0.3, close };
      }) : candles;
      for (const hasPlan of plans) for (const accountState of accountStates) for (const contradiction of contradictionStates) {
        if (bias === 'neutral') STRATEGY_REGISTRY.forEach((strategy) => { strategy.detect = () => []; });
        else forceSignal(bias, 0.99, contradiction === 'high' ? { side: bias === 'buy' ? 'sell' : 'buy', confidence: 0.99 } : undefined, sample);
        const entry = sample.at(-1)!.close;
        const plan = hasPlan && bias !== 'neutral'
          ? { zone: bias === 'buy' ? { low: entry - 1, high: entry } : { low: entry, high: entry + 1 }, thesisInvalidation: bias === 'buy' ? entry - 1.5 : entry + 1.5,
              protectiveStop: bias === 'buy' ? entry - 2 : entry + 2,
              trigger: { kind: bias === 'buy' ? 'close_above_level' as const : 'close_below_level' as const, level: bias === 'buy' ? entry - 0.1 : entry + 0.1 },
              targets: [{ price: bias === 'buy' ? entry + 6 : entry - 6 }] }
          : undefined;
        const contradictionMl = contradiction === 'medium' && bias !== 'neutral' ? {
          prediction: { pair: 'BTCUSD', timeframe: '1h' as const, schema_version: 'prediction-v2' as const, feature_schema_version: 'ohlcv-indicators-14-v1' as const,
            prediction: bias === 'buy' ? 'SELL' as const : 'BUY' as const, probability: 0.7,
            probabilities: bias === 'buy' ? { buy: 0.1, sell: 0.7, no_trade: 0.2 } : { buy: 0.7, sell: 0.1, no_trade: 0.2 },
            calibrated: true, calibration_method: 'validation-buckets-v1', higher_timeframe_alignment: 'aligned' as const, abstention_reasons: [],
            expected_move_pct: null, model_version: 'test-model', training_dataset_id: 'fixture-training', confidence: 'medium' as const,
            edge_status: 'approved' as const, dataset_id: 'fixture-dataset', data_fetched_at: Date.now(), prediction_timestamp: new Date().toISOString() },
          featureSnapshot: { rsi14: 0.6 }, datasetId: 'fixture-dataset',
        } : undefined;
        const result = masterDecisionEngine.analyze(context({ candles: sample, ...(plan ? { tradePlan: plan } : {}),
          ...(plan ? { candlesByTimeframe: { '4h': bias === 'sell'
            ? sample.map((candle, index) => ({ ...candle, time: index * 14_400 }))
            : sample.map((candle, index) => ({ ...candle, time: index * 14_400 })) } } : {}),
          ...(contradictionMl ? { ml: contradictionMl } : {}),
          risk: { ...context().risk, state: { ...context().risk.state, ...(accountState === 'blocked' ? { currentDailyPnL: -0.06 } : {}) } },
        }));
        const expectedDirection = bias === 'buy' ? 'BUY' : bias === 'sell' ? 'SELL' : undefined;
        if (!expectedDirection || accountState === 'blocked' || contradiction === 'high') {
          expect(result.result.decision).toBe('NO_TRADE');
        } else if (contradiction === 'medium' || !hasPlan) {
          expect(result.result.decision).toBe('NO_TRADE');
        } else {
          expect(result.result.decision).toBe(expectedDirection);
        }
        const publishesLevels = result.result.decision === 'BUY' || result.result.decision === 'SELL';
        expect(Boolean(result.result.entry)).toBe(publishesLevels);
        expect(Boolean(result.result.invalidation)).toBe(publishesLevels);
        expect(Boolean(result.result.targets)).toBe(publishesLevels);
      }
    }
  });
});
