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
