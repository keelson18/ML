import { describe, expect, it } from 'vitest';
import { evaluateModelApproval } from './ml-approval';

function candidate(overrides: Record<string, unknown> = {}) {
  return {
    calibrated: true,
    no_edge: false,
    cost_assumptions: { status: 'verified', spread: 0.0003, fee: 0.0005, slippage: 0.0002 },
    test_metrics: {
      expectedNetReturnPct: 0.18, expectedNetReturnSamples: 40,
      baselineComparison: { beatsBaseline: true, modelWins: 45, baselineWins: 20, discordantPairs: 65, modelWinsLowerBound: 0.58 },
      majorityBaselineComparison: { beatsBaseline: true, modelWins: 50, baselineWins: 18, discordantPairs: 68, modelWinsLowerBound: 0.61 },
    },
    ...overrides,
  };
}

describe('strict ML model approval policy', () => {
  it('approves only calibrated models with two baseline wins and positive net return after verified costs', () => {
    expect(evaluateModelApproval(candidate())).toEqual({ approved: true, blockers: [] });
  });

  it('blocks missing cost evidence and non-positive held-out net return', () => {
    const result = evaluateModelApproval(candidate({
      cost_assumptions: { status: 'unavailable', spread: null, fee: null, slippage: null },
      test_metrics: {
        expectedNetReturnPct: 0, expectedNetReturnSamples: 40,
        baselineComparison: { beatsBaseline: true, modelWins: 45, baselineWins: 20, discordantPairs: 65, modelWinsLowerBound: 0.58 },
        majorityBaselineComparison: { beatsBaseline: true, modelWins: 50, baselineWins: 18, discordantPairs: 68, modelWinsLowerBound: 0.61 },
      },
    }));
    expect(result.approved).toBe(false);
    expect(result.blockers.join(' ')).toContain('spread, commission and slippage');
    expect(result.blockers.join(' ')).toContain('net return');
  });

  it('blocks an artifact that fails either benchmark even when its other metrics look good', () => {
    const result = evaluateModelApproval(candidate({
      test_metrics: {
        expectedNetReturnPct: 0.5, expectedNetReturnSamples: 40,
        baselineComparison: { beatsBaseline: true, modelWins: 45, baselineWins: 20, discordantPairs: 65, modelWinsLowerBound: 0.58 },
        majorityBaselineComparison: { beatsBaseline: false, modelWins: 18, baselineWins: 50, discordantPairs: 68, modelWinsLowerBound: 0.2 },
      },
    }));
    expect(result.approved).toBe(false);
    expect(result.blockers.join(' ')).toContain('majority-class baseline');
  });
});
