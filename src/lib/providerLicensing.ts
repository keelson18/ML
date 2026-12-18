import type { MarketDataProvider } from './types';

export type LicensingVerificationStatus = 'approved' | 'terms_unverified' | 'disabled';

export interface ProviderLicensingRecord {
  provider: MarketDataProvider;
  plan: 'free_or_personal' | 'commercial' | 'exchange_public_feed' | 'unknown';
  verificationStatus: LicensingVerificationStatus;
  publicDisplayPermitted: boolean;
  redistributionPermitted: boolean;
  derivedAnalyticsPermitted: boolean;
  attributionRequired: boolean;
  reviewReference: string | null;
  reviewDate: string | null;
  renewalDate: string | null;
  limitations: readonly string[];
}

const PROVIDER_LICENSING: Readonly<Record<MarketDataProvider, ProviderLicensingRecord>> = {
  massive: {
    provider: 'massive',
    plan: 'unknown',
    verificationStatus: 'terms_unverified',
    publicDisplayPermitted: false,
    redistributionPermitted: false,
    derivedAnalyticsPermitted: false,
    attributionRequired: true,
    reviewReference: null,
    reviewDate: null,
    renewalDate: null,
    limitations: ['Plan and commercial/public-display rights must be confirmed in writing before public data display.'],
  },
  twelvedata: {
    provider: 'twelvedata',
    plan: 'unknown',
    verificationStatus: 'terms_unverified',
    publicDisplayPermitted: false,
    redistributionPermitted: false,
    derivedAnalyticsPermitted: false,
    attributionRequired: true,
    reviewReference: null,
    reviewDate: null,
    renewalDate: null,
    limitations: ['Free and personal plans must not be assumed suitable for public or commercial redistribution.'],
  },
  binanceus: {
    provider: 'binanceus',
    plan: 'exchange_public_feed',
    verificationStatus: 'terms_unverified',
    publicDisplayPermitted: false,
    redistributionPermitted: false,
    derivedAnalyticsPermitted: false,
    attributionRequired: false,
    reviewReference: null,
    reviewDate: null,
    renewalDate: null,
    limitations: ['Exchange/provider display and redistribution terms require fresh verification before public launch.'],
  },
};

export function getProviderLicensingRecord(provider: MarketDataProvider): ProviderLicensingRecord {
  return { ...PROVIDER_LICENSING[provider], limitations: [...PROVIDER_LICENSING[provider].limitations] };
}

export function getProviderLicensingRegister(): ProviderLicensingRecord[] {
  return (['binanceus', 'twelvedata', 'massive'] as const)
    .map((provider) => getProviderLicensingRecord(provider));
}
