export type SignalTerminalState = 'invalidated' | 'expired' | 'outcome_recorded';

export interface SignalOutcomeTouch {
  invalidationReached: boolean;
  targetReached: boolean;
  horizonComplete: boolean;
}

export function resolveSignalTerminalOutcome(touch: SignalOutcomeTouch): {
  state: SignalTerminalState | null;
  terminalReason: 'invalidation' | 'target' | 'horizon' | null;
} {
  // Deterministic precedence for candles that touch several levels:
  // invalidation, then target, then the observation horizon.
  if (touch.invalidationReached) return { state: 'invalidated', terminalReason: 'invalidation' };
  if (touch.targetReached) return { state: 'outcome_recorded', terminalReason: 'target' };
  if (touch.horizonComplete) return { state: 'expired', terminalReason: 'horizon' };
  return { state: null, terminalReason: null };
}
