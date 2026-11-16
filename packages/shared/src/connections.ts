/**
 * E22 / US-104: what a connection to an outside provider may read. Each scope is asked for by name;
 * nothing outside the list is ever read (FR-227).
 */
export const CONNECTION_SCOPES = ['accounts', 'balances', 'transactions', 'statements', 'payment_confirmations'] as const;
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

/**
 * E23 / US-107 / FR-237: how long each kind of provider fact counts as current. A balance read once a
 * day is current for a day and a half; an account's name and number change rarely.
 */
export const FRESHNESS_HOURS: Record<ConnectionScope, number> = {
  accounts: 24 * 30,
  balances: 36,
  transactions: 36,
  statements: 24 * 45,
  // A confirmation is about something that already happened; it does not go out of date in a day.
  payment_confirmations: 24 * 30,
};

/** FR-239: every figure carries one of five labels. US-107 settles the first two, for provider facts. */
export const FIGURE_LABELS = ['verified', 'stale', 'user_recorded', 'computed', 'estimated'] as const;
export type FigureLabel = (typeof FIGURE_LABELS)[number];

/**
 * FR-238, AC-23.1: a provider fact is verified only inside its window; past it, it is stale and shows its
 * age. One function, so the API and every screen draw the line in the same place.
 */
export function freshnessOf(fact: { fetchedAt: string | Date; freshUntil: string | Date }, now: Date): { label: 'verified' | 'stale'; ageSeconds: number } {
  const fetched = new Date(fact.fetchedAt).getTime();
  const until = new Date(fact.freshUntil).getTime();
  return { label: now.getTime() < until ? 'verified' : 'stale', ageSeconds: Math.max(0, Math.floor((now.getTime() - fetched) / 1000)) };
}

/** US-108 / FR-242: what a person decides about a disagreement — recorded with both figures as they stood. */
export const CONFLICT_DECISIONS = ['provider_correct', 'mine_correct'] as const;
export type ConflictDecision = (typeof CONFLICT_DECISIONS)[number];

/**
 * E26 / US-116: what a payment provider says happened to a payment. Only `confirmed` is a verified
 * response; the others are shown as the provider's word for where things stand, never as paid (FR-269).
 */
export const PAYMENT_CONFIRMATION_STATUSES = ['confirmed', 'pending', 'failed', 'reversed'] as const;
export type PaymentConfirmationStatus = (typeof PAYMENT_CONFIRMATION_STATUSES)[number];

/** FR-264: a confirmed payment is recorded with this label — and UFE never initiates, changes or retries one. */
export const PROVIDER_VERIFIED = 'provider_verified' as const;
