export const NO_TRADE_REASONS = {
  DATA_QUALITY_BLOCKED: 'data_quality_blocked',
  HIGHER_TIMEFRAME_CONFLICT: 'higher_timeframe_conflict',
  HIGH_SEVERITY_CONTRADICTION: 'high_severity_contradiction',
  MEDIUM_SEVERITY_CONTRADICTION: 'medium_severity_contradiction',
  RISK_REJECTED: 'risk_rejected',
  STRATEGY_DETECTOR_FAILED: 'strategy_detector_failed',
  NO_DIRECTIONAL_EVIDENCE: 'no_directional_evidence',
  NO_STRUCTURAL_PLAN: 'no_structural_plan',
  CANDLE_NOT_CONFIRMED: 'candle_not_confirmed',
  ENTRY_TRIGGER_NOT_CONFIRMED: 'entry_trigger_not_confirmed',
  RISK_REWARD_BELOW_MINIMUM: 'risk_reward_below_minimum',
  COST_ASSUMPTIONS_MISSING: 'cost_assumptions_missing',
  ML_EXPECTED_MOVE_BELOW_COSTS: 'ml_expected_move_below_costs',
  CONFIDENCE_BELOW_THRESHOLD: 'confidence_below_threshold',
  MULTI_TIMEFRAME_DATA_MISSING: 'multi_timeframe_data_missing',
} as const;

export type NoTradeReasonCode = typeof NO_TRADE_REASONS[keyof typeof NO_TRADE_REASONS];
