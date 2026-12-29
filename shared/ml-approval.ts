export interface ModelApprovalCheck {
  approved: boolean;
  blockers: string[];
}

/** Shared approval policy for immutable ML artifacts. */
export function evaluateModelApproval(value: unknown): ModelApprovalCheck {
  const row = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
  const testMetrics = row.test_metrics && typeof row.test_metrics === 'object' && !Array.isArray(row.test_metrics)
    ? row.test_metrics as Record<string, unknown> : {};
  const costs = row.cost_assumptions && typeof row.cost_assumptions === 'object' && !Array.isArray(row.cost_assumptions)
    ? row.cost_assumptions as Record<string, unknown> : {};
  const blockers: string[] = [];
  if (row.calibrated !== true) blockers.push('Probability calibration is not verified.');
  if (row.no_edge !== false) blockers.push('The model has not cleared its no-edge gate.');
  for (const [key, label] of [['baselineComparison', 'momentum'], ['majorityBaselineComparison', 'majority-class']] as const) {
    const comparison = testMetrics[key] && typeof testMetrics[key] === 'object'
      ? testMetrics[key] as Record<string, unknown> : {};
    if (comparison.beatsBaseline !== true
      || typeof comparison.modelWins !== 'number' || typeof comparison.baselineWins !== 'number'
      || comparison.modelWins <= comparison.baselineWins
      || typeof comparison.discordantPairs !== 'number' || comparison.discordantPairs < 20
      || typeof comparison.modelWinsLowerBound !== 'number' || comparison.modelWinsLowerBound <= 0.5) {
      blockers.push(`The model has not demonstrated a statistically supported advantage over the ${label} baseline.`);
    }
  }
  if (costs.status !== 'verified'
    || !(['spread', 'fee', 'slippage'] as const).every((key) =>
      typeof costs[key] === 'number' && Number.isFinite(costs[key]) && (costs[key] as number) >= 0 && (costs[key] as number) < 1)) {
    blockers.push('Verified instrument-specific spread, commission and slippage evidence is missing.');
  }
  if (typeof testMetrics.expectedNetReturnPct !== 'number'
    || !Number.isFinite(testMetrics.expectedNetReturnPct) || testMetrics.expectedNetReturnPct <= 0
    || typeof testMetrics.expectedNetReturnSamples !== 'number' || !Number.isInteger(testMetrics.expectedNetReturnSamples)
    || testMetrics.expectedNetReturnSamples < 30) {
    blockers.push('Held-out expected net return after execution costs must be positive across at least 30 actionable test predictions.');
  }
  return { approved: blockers.length === 0, blockers };
}
