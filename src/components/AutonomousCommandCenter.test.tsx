import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { BackendDecision } from '../lib/backend-api';
import AutonomousCommandCenter from './AutonomousCommandCenter';

function markup(options: { decision?: BackendDecision | null; error?: string | null; loading?: boolean; hasCandles?: boolean } = {}) {
  return renderToStaticMarkup(<AutonomousCommandCenter
    symbol="BTCUSD" timeframe="1h" candles={options.hasCandles ? [{ time: 1_700_000_000, open: 100, high: 101, low: 99, close: 100, volume: 1 }] : []}
    candlesStale={false} serverDecision={options.decision ?? null}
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

  it('shows the backend decision and its reason as the main recommendation', () => {
    const decision = {
      decision: 'NO_TRADE', confidence: 0.2, strategy: 'Trend pullback', supportingEvidence: [], contradictions: [],
      reasoning: 'Trigger candle did not close.', explanation: 'Trigger candle did not close.', timestamp: new Date().toISOString(),
      stages: { setupDetection: { status: 'evaluated', reason: 'A setup was detected.' }, entryConfirmation: { status: 'not_confirmed', reason: 'No close.' }, riskApproval: { status: 'not_applicable', reasons: [] }, finalDecision: { action: 'NO_TRADE', reason: 'Trigger candle did not close.' } },
    } as BackendDecision;
    const html = markup({ decision, hasCandles: true });
    expect(html).toContain('NO_TRADE');
    expect(html).toContain('Trigger candle did not close.');
    expect(html).not.toContain('Local strategy context');
  });
});
