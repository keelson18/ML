import { describe, expect, it } from 'vitest';
import { ProviderBackoff } from './providerBackoff';

// Provider Retry-After pauses later calls without imposing a local request quota.
describe('ProviderBackoff', () => {
  it('waits only for provider-directed backoff and tracks 429 diagnostics', async () => {
    let now = 0;
    const backoff = new ProviderBackoff(() => now, async (ms) => { now += ms; });
    backoff.record429(3_000);
    expect(backoff.snapshot()).toEqual({ backoffUntil: new Date(3_000).toISOString(), last429At: new Date(0).toISOString() });
    await backoff.wait();
    expect(now).toBe(3_000);
    expect(backoff.snapshot().backoffUntil).toBeNull();
  });

  it('does not wait when the provider has not returned a 429', async () => {
    const backoff = new ProviderBackoff(() => 0, async () => { throw new Error('unexpected wait'); });
    await expect(backoff.wait()).resolves.toBeUndefined();
  });
});
