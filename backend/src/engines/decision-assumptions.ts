/** Shared decision thresholds reported by live decisions and backtest results. */
export const DECISION_ASSUMPTIONS = Object.freeze({
  minimumConfidence: 0.55,
  minimumRiskReward: 2,
  verifiedCandleClosureRequired: true,
});

export interface DecisionAssumptions {
  minimumConfidence: number;
  minimumRiskReward: number;
  verifiedCandleClosureRequired: true;
  executionCosts?: { feeRatePerSide: number; spreadRateRoundTrip: number; slippageRatePerSide: number };
}

export function resolveDecisionAssumptions(
  minimumRiskReward: number = DECISION_ASSUMPTIONS.minimumRiskReward,
  executionCosts?: DecisionAssumptions['executionCosts'],
): DecisionAssumptions {
  return { ...DECISION_ASSUMPTIONS, minimumRiskReward, ...(executionCosts ? { executionCosts } : {}) };
}
