import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { BackendDecision } from '../lib/backend-api';
import type { TrendSnapshot } from '../lib/trend';
import { DECISION_ASSUMPTIONS } from '../../backend/src/engines/decision-assumptions';
import AutonomousCommandCenter from './AutonomousCommandCenter';

function markup(options: { decision?: BackendDecision | null; error?: string | null; loading?: boolean; hasCandles?: boolean; candlesStale?: boolean; priceIsLive?: boolean } = {}) {
  return renderToStaticMarkup(<AutonomousCommandCenter
    symbol="BTCUSD" timeframe="1h" candles={options.hasCandles ? [{ time: 1_700_000_000, open: 100, high: 101, low: 99, close: 100, volume: 1 }] : []}
    candlesStale={options.candlesStale ?? false} priceIsLive={options.priceIsLive ?? false} serverDecision={options.decision ?? null}
    serverDecisionError={options.error ?? null} markets={[]} onSymbolChange={() => undefined}
    theme="dark" livePrice={null} loading={options.loading ?? false}
  />);
}

describe('AutonomousCommandCenter authoritative decision display', () => {
  it('shows ANALYSING while the backend has not returned a decision', () => {
    expect(markup({ loading: true })).toContain('ANALYSING');
  });

  it('shows DATA UNAVAILABLE when there is no usable chart data', () => {
    expect(markup()).toContain('DATA UNAVAILABLE');
  });

  it('labels REST and unverified prices as latest available rather than current', () => {
    const html = markup({ hasCandles: true, candlesStale: true, priceIsLive: false });
    expect(html).toContain('Latest available');
    expect(html).not.toContain('Current price');
    expect(html).toContain('LATEST AVAILABLE');
  });

  it('labels the price current only when the server confirms a live tick', () => {
    const html = markup({ hasCandles: true, priceIsLive: true });
    expect(html).toContain('Current price');
    expect(html).toContain('CURRENT');
  });

  it('keeps feed freshness language out of the trading surface while withholding decisions on unverified data', () => {
    const html = markup({ candlesStale: true, hasCandles: true });
    expect(html).toContain('ANALYSIS PAUSED');
    expect(html).toContain('NO_TRADE');
    expect(html).not.toContain('STALE');
    expect(html).not.toContain('DELAYED');
    expect(html).not.toContain('BULLISH BIAS');
    expect(html).not.toContain('BEARISH BIAS');
  });

  it('shows the backend decision and its reason as the main recommendation', () => {
    const trendSnapshot: TrendSnapshot = {
      schemaVersion: '1.0.0', configVersion: 'trend-ensemble-1.0.1', symbol: 'BTCUSD', timeframe: '1h', inputContextId: 'test',
      dataState: 'ready', candleClosure: 'verified_closed', direction: 'neutral', strength: 'weak', regime: 'ranging', volatility: 'normal',
      phase: 'developing', directionScore: 0, confidence: 0.2, confidenceSemantics: 'evidence_score_not_calibrated_probability',
      components: Object.fromEntries(['structure', 'directionalMovement', 'movingAverage', 'momentum', 'persistence', 'dataQuality'].map((key) => [key, { score: null, weight: 0, explanation: 'Fixture.' }])) as TrendSnapshot['components'],
      indicators: {}, candleTime: 1_700_000_000, asOf: new Date().toISOString(), reasons: [],
      higherTimeframe: { status: 'unavailable', reason: 'Fixture has no higher-timeframe context.' },
    };
    const decision = {
      decision: 'NO_TRADE', marketBias: 'neutral', confidence: 0.2, confidencePct: 20,
      opportunity: { direction: 'BUY', status: 'WATCHING', entryZone: { low: 99, high: 101 }, entry: 101,
        trigger: { kind: 'close_above_level', level: 102 }, triggerConfirmed: false, thesisInvalidation: 98,
        protectiveStop: 97.5, targets: [{ price: 105 }, { price: 109 }], grossRiskReward: 2,
        blockers: ['Wait for a closed candle to confirm the entry trigger.'] },
      confidenceBreakdown: { factors: [], contradictionPenalty: 0, riskBlocked: false, dataQualityBlocked: false, contradictionBlocked: false },
      strategy: 'Trend pullback', supportingEvidence: [], contradictions: [], engineVersions: { 'master-decision': '1.1.0' },
      reasoning: 'Trigger candle did not close.', explanation: 'Trigger candle did not close.', timestamp: new Date().toISOString(),
      stages: { setupDetection: { status: 'evaluated', reason: 'A setup was detected.' }, entryConfirmation: { status: 'not_confirmed', reason: 'No close.' }, riskApproval: { status: 'not_applicable', reasons: [] }, finalDecision: { action: 'NO_TRADE', reason: 'Trigger candle did not close.' } },
      decisionTrace: {
        marketContext: { trend: 'neutral', volatility: 'normal', momentum: 'neutral', session: 'unknown', regime: 'ranging' }, trendSnapshot, smcConfigVersion: 'smc-2.0.0',
        chartRead: { bias: 'neutral', location: 'mid-range', suggestedSetup: null, summary: 'Neutral range.' },
        aggregateDirection: { direction: 'neutral', score: 0, supporting: [], opposing: [], trendCarry: false, reason: 'No strategy signals.' },
        detectedPatterns: [], smcZones: [], selectedStrategy: { id: 'trend-following', name: 'Trend pullback', version: '1.0.0' }, evaluatedStrategies: [], strategyFailures: [],
        directionalSupport: { buy: [], sell: [] }, countedEvidence: [], higherTimeframe: { available: false, reason: 'Unavailable.' }, conflicts: [], gates: [],
        assumptions: DECISION_ASSUMPTIONS, finalAction: { action: 'NO_TRADE', reason: 'Trigger candle did not close.' },
      },
      seriesRevision: 1, candleTime: 1_700_000_000,
      researchContext: { status: 'not_applicable', authoritative: false, note: 'Fixture.', items: [] }, journalStatus: 'recorded',
    } as BackendDecision;
    const html = markup({ decision, hasCandles: true });
    expect(html).toContain('NO_TRADE');
    expect(html).toContain('Detected opportunity');
    expect(html).toContain('WATCHING');
    expect(html).toContain('Protective stop');
    expect(html).toContain('Entry reference');
    expect(html).toContain('Thesis invalidation');
    expect(html).toContain('Wait for a closed candle to confirm the entry trigger.');
    expect(html).toContain('Trigger candle did not close.');
    expect(html).not.toContain('Local strategy context');
  });
});
