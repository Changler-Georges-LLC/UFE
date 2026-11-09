import type { AccountHolder, ConnectionScope, ConnectionStatus } from '@ufe/shared';

/** E22: what GET /v1/connections/providers gives. */
export interface Provider {
  key: string;
  name: string;
  kind: 'bank';
  testMode: boolean;
  scopes: ConnectionScope[];
  frequency: 'daily';
}

/** US-104 / FR-229: the consent screen, for exactly this request. */
export interface ConsentNotice {
  version: string;
  provider: { key: string; name: string; testMode: boolean };
  space: { id: string; kind: 'personal' | 'household' | 'business'; name: string | null };
  /** US-106: whose accounts. */
  holder: AccountHolder;
  scopes: ConnectionScope[];
  frequency: 'daily';
  months: number;
  expiresAt: string;
  viewers: { email: string; role: string }[];
}

export interface Connection {
  id: string;
  provider: { key: string; name: string; testMode: boolean };
  holder: AccountHolder;
  scopes: ConnectionScope[];
  status: ConnectionStatus;
  noticeVersion: string;
  consentedBy: string;
  consentedAt: string;
  months: number;
  expiresAt: string;
  /** US-105 / AC-22.2: the notice changed — nothing is read until it is agreed to again. */
  reconsentRequired: boolean;
  /** FR-236: how it stopped, when it has. */
  ended: { kind: 'revoked' | 'suspended'; actor: 'user' | 'provider' | 'platform'; reason: string | null; at: string } | null;
  lastReadAt: string | null;
  facts: number;
  events: { kind: 'consented' | 'revoked' | 'suspended' | 'reconsented'; actor: string; actorEmail: string | null; noticeVersion: string; reason: string | null; at: string }[];
}

/** Which consent errors have their own words. */
export const CONSENT_ERRORS = ['notice_changed', 'forbidden'] as const;

/** US-107: GET /v1/spaces/:id/provider-balances — the latest balance per account, with age and label. */
export interface ProviderBalance {
  connectionId: string;
  provider: { key: string; name: string; testMode: boolean };
  connectionStatus: string;
  account: { ref: string; name: string | null; type: string | null; last4: string | null };
  amountMinor: string;
  currency: string;
  asOf: string;
  fetchedAt: string;
  freshUntil: string;
  ageSeconds: number;
  label: 'verified' | 'stale';
}
