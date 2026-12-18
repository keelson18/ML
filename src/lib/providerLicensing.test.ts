import { describe, expect, it } from 'vitest';
import { getProviderLicensingRecord, getProviderLicensingRegister } from './providerLicensing';

describe('provider licensing register', () => {
  it('fails safe and does not claim public rights without verification', () => {
    for (const provider of ['massive', 'twelvedata', 'binanceus'] as const) {
      const record = getProviderLicensingRecord(provider);
      expect(record.verificationStatus).toBe('terms_unverified');
      expect(record.publicDisplayPermitted).toBe(false);
      expect(record.redistributionPermitted).toBe(false);
      expect(record.derivedAnalyticsPermitted).toBe(false);
    }
  });

  it('returns all provider records independently', () => {
    const register = getProviderLicensingRegister();
    expect(register.map(({ provider }) => provider)).toEqual(['binanceus', 'twelvedata', 'massive']);
    expect(getProviderLicensingRecord('binanceus').limitations).not.toContain('test mutation');
  });
});
