/**
 * E22 / US-104: what a connection to an outside provider may read. Each scope is asked for by name;
 * nothing outside the list is ever read (FR-227).
 */
export const CONNECTION_SCOPES = ['accounts', 'balances', 'transactions', 'statements'] as const;
export type ConnectionScope = (typeof CONNECTION_SCOPES)[number];

/** FR-230: how long the person agrees to; continuous access defaults to twelve months. */
export const CONNECTION_MONTHS = [1, 3, 6, 12] as const;
export type ConnectionMonths = (typeof CONNECTION_MONTHS)[number];
export const DEFAULT_CONNECTION_MONTHS: ConnectionMonths = 12;

/** As stored. `expired` is never stored: it is read from the date. */
export const CONNECTION_STATUSES = ['active', 'suspended', 'revoked', 'expired'] as const;
export type ConnectionStatus = (typeof CONNECTION_STATUSES)[number];

/** FR-234: everything that happens to a connection, each with who did it and the notice in force. */
export const CONNECTION_EVENT_KINDS = ['consented', 'revoked', 'suspended', 'reconsented'] as const;
export type ConnectionEventKind = (typeof CONNECTION_EVENT_KINDS)[number];

/** FR-236: who may end a connection. */
export const CONNECTION_ACTORS = ['user', 'provider', 'platform'] as const;
export type ConnectionActor = (typeof CONNECTION_ACTORS)[number];

/**
 * UFE's own consent wording. When it changes, so does every notice version — and with US-105,
 * every connection consented under the old one needs consent again (AC-22.2).
 */
export const CONSENT_NOTICE_VERSION = '2026-11-08';

/** US-105 / FR-236: why a person ended a connection — optional, and shown back. */
export const USER_REVOKE_REASONS = ['not_needed', 'privacy', 'wrong_account', 'other'] as const;
export type UserRevokeReason = (typeof USER_REVOKE_REASONS)[number];

/** FR-232, AC-22.2: why a connection stopped reading until the person agrees again. */
export const SUSPENSION_REASONS = ['terms_changed', 'notice_changed'] as const;
export type SuspensionReason = (typeof SUSPENSION_REASONS)[number];

/**
 * US-106 / FR-233: whose an account is at the provider — a person's (cédula) or a business's (RNC).
 * A business space's connection reads business accounts only; any other space's, personal ones only.
 */
export const ACCOUNT_HOLDERS = ['personal', 'business'] as const;
export type AccountHolder = (typeof ACCOUNT_HOLDERS)[number];
export const holderFor = (spaceKind: 'personal' | 'household' | 'business'): AccountHolder => (spaceKind === 'business' ? 'business' : 'personal');
