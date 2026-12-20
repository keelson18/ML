import { describe, expect, it } from 'vitest';
import { marketAnalysisIdempotencyKey } from './market-analysis-id';

describe('market analysis snapshot identity', () => {
  it('is stable when engine-version keys are supplied in a different order', () => {
    const base = { symbol: 'BTCUSD', timeframe: '1h' as const, candleTime: '2026-12-20T12:00:00.000Z' };
    expect(marketAnalysisIdempotencyKey({ ...base, engineVersions: { 'master-decision': '1.2.0', 'smc-config': 'smc-2.0.0' } }))
      .toBe(marketAnalysisIdempotencyKey({ ...base, engineVersions: { 'smc-config': 'smc-2.0.0', 'master-decision': '1.2.0' } }));
  });

  it('creates a new snapshot identity when an SMC config version changes', () => {
    const base = { symbol: 'BTCUSD', timeframe: '1h' as const, candleTime: '2026-12-20T12:00:00.000Z', engineVersions: { 'master-decision': '1.2.0' } };
    expect(marketAnalysisIdempotencyKey({ ...base, engineVersions: { ...base.engineVersions, 'smc-config': 'smc-2.0.0' } }))
      .not.toBe(marketAnalysisIdempotencyKey({ ...base, engineVersions: { ...base.engineVersions, 'smc-config': 'smc-2.1.0' } }));
  });
});
