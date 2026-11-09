import type { ConnectionScope, ConnectionStatus } from '@ufe/shared';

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
  scopes: ConnectionScope[];
  frequency: 'daily';
  months: number;
  expiresAt: string;
  viewers: { email: string; role: string }[];
}

export interface Connection {
  id: string;
  provider: { key: string; name: string; testMode: boolean };
  scopes: ConnectionScope[];
  status: ConnectionStatus;
  noticeVersion: string;
  consentedBy: string;
  consentedAt: string;
  months: number;
  expiresAt: string;
  events: { kind: 'consented' | 'revoked' | 'suspended' | 'reconsented'; actor: string; actorEmail: string | null; noticeVersion: string; reason: string | null; at: string }[];
}

/** Which consent errors have their own words. */
export const CONSENT_ERRORS = ['notice_changed', 'forbidden'] as const;
