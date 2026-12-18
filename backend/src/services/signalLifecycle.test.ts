import { describe, expect, it } from 'vitest';
import { resolveSignalTerminalOutcome } from './signalLifecycle';

describe('signal terminal outcome precedence', () => {
  it('prioritizes invalidation over target and horizon', () => {
    expect(resolveSignalTerminalOutcome({ invalidationReached: true, targetReached: true, horizonComplete: true }))
      .toEqual({ state: 'invalidated', terminalReason: 'invalidation' });
  });

  it('prioritizes target over horizon', () => {
    expect(resolveSignalTerminalOutcome({ invalidationReached: false, targetReached: true, horizonComplete: true }))
      .toEqual({ state: 'outcome_recorded', terminalReason: 'target' });
  });

  it('expires at horizon when neither invalidation nor target was reached', () => {
    expect(resolveSignalTerminalOutcome({ invalidationReached: false, targetReached: false, horizonComplete: true }))
      .toEqual({ state: 'expired', terminalReason: 'horizon' });
  });

  it('leaves open signals unresolved', () => {
    expect(resolveSignalTerminalOutcome({ invalidationReached: false, targetReached: false, horizonComplete: false }))
      .toEqual({ state: null, terminalReason: null });
  });
});
