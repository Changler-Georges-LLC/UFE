import { sql } from 'drizzle-orm';
import type { TaxCategory, TaxObligation, TaxQuestion, PayFrequency, HolidayKey, ItbisTreatment, CalculableDomain, RuleFigureInputs, RuleDomain, RuleSetStatus, SourceConfidence, AccountHolder, CountResolution, TransferState, LandedCostBasis, ValuationMethod, CommitmentState, DimensionKind, AccrualKind, DepreciationMethod, ParseConfidence, GapAnswer, RetirementSource, ClaimStatus, ClaimStatusSource, ConflictDecision, CoverageSource, PolicyKind, PremiumCadence, CreditBureau, CreditItemKind, CreditItemStatus, DisputeClaim, DisputeEventKind, DisputeOutcome, DisputeParty, ConnectionActor, ConnectionEventKind, ConnectionScope, DeliveryMode, NotificationCategory, NotificationKind, EcfState, FeedbackCategory, Locale } from '@ufe/shared';
import {
  AnyPgColumn,
  customType,
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/** FR-001: one account per normalized email; unusable until the email is verified. */
export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    email: text('email').notNull(),
    passwordHash: text('password_hash').notNull(),
    locale: text('locale').notNull().default('es'),
    /** US-027: email me what is coming due. On unless turned off. */
    dueReminders: boolean('due_reminders').notNull().default(true),
    emailVerifiedAt: timestamptz('email_verified_at'),
    /** US-068 / FR-137: set when the account is deleted; the row stays, emptied, so history keeps its attribution. */
    deletedAt: timestamptz('deleted_at'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('users_email_key').on(t.email),
    // Normalization is enforced by the database, not only by the service.
    check('users_email_normalized', sql`${t.email} = lower(btrim(${t.email}))`),
    check('users_locale_known', sql`${t.locale} in ('es', 'en', 'fr')`),
  ],
);

/** Only a SHA-256 hash of each token is stored; the raw token exists only in the email. */
export const emailVerificationTokens = pgTable(
  'email_verification_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamptz('expires_at').notNull(),
    usedAt: timestamptz('used_at'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('email_verification_tokens_hash_key').on(t.tokenHash),
    index('email_verification_tokens_user_idx').on(t.userId),
  ],
);

export const SPACE_KINDS = ['personal', 'household', 'business'] as const;
export type SpaceKind = (typeof SPACE_KINDS)[number];

/** FR-008: the six roles. What each may do lives in one authorization service, not here. */
export const ROLES = ['owner', 'administrator', 'contributor', 'viewer', 'professional', 'support'] as const;
export type Role = (typeof ROLES)[number];

/**
 * FR-005: a space owns its own ledger and chart of accounts; records never merge across spaces.
 * FR-004: every user has exactly one personal space, created at sign-up.
 */
export const spaces = pgTable(
  'spaces',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kind: text('kind').$type<SpaceKind>().notNull(),
    /** Null only for a personal space, which the interface names in the reader's language. */
    name: text('name'),
    ownerUserId: uuid('owner_user_id')
      .notNull()
      .references(() => users.id),
    /** ISO 4217; the currency the space reports in (one per space). */
    functionalCurrency: text('functional_currency').notNull().default('DOP'),
    /** IANA zone; due dates and period boundaries are computed in it. */
    timezone: text('timezone').notNull().default('America/Santo_Domingo'),
    /**
     * US-039 / FR-077: two members recording the same bill within this many days of each other record
     * one obligation, not two. Households only; 0 turns it off.
     */
    sharedBillWindowDays: integer('shared_bill_window_days').notNull().default(3),
    /** US-057 / FR-113: the month the fiscal year starts; January unless the business closes its year at another quarter end. */
    fiscalYearStartMonth: integer('fiscal_year_start_month').notNull().default(1),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('spaces_shared_bill_window', sql`${t.sharedBillWindowDays} between 0 and 14`),
    check('spaces_fiscal_year_start', sql`${t.fiscalYearStartMonth} between 1 and 12`),
    uniqueIndex('spaces_one_personal_per_user').on(t.ownerUserId).where(sql`${t.kind} = 'personal'`),
    check('spaces_kind_known', sql`${t.kind} in ('personal', 'household', 'business')`),
    check('spaces_named_unless_personal', sql`${t.kind} = 'personal' or ${t.name} is not null`),
    check('spaces_currency_iso', sql`${t.functionalCurrency} ~ '^[A-Z]{3}$'`),
  ],
);

/** A user's access to a space. Nothing is granted except through an active membership. */
export const memberships = pgTable(
  'memberships',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    role: text('role').$type<Role>().notNull(),
    status: text('status').$type<'active' | 'removed'>().notNull().default('active'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    /** FR-010: removal is recorded, never deleted, so history keeps its attribution. */
    removedAt: timestamptz('removed_at'),
    removedByUserId: uuid('removed_by_user_id').references(() => users.id),
    /** E31 / FR-306: a professional seat ends on its own at this moment (90 days by default); no other role carries one. */
    seatExpiresAt: timestamptz('seat_expires_at'),
  },
  (t) => [
    uniqueIndex('memberships_space_user_key').on(t.spaceId, t.userId),
    check('memberships_seat_professional_only', sql`(${t.role} = 'professional') = (${t.seatExpiresAt} is not null)`),
    check('memberships_removal_recorded', sql`(${t.status} = 'removed') = (${t.removedAt} is not null)`),
    index('memberships_user_idx').on(t.userId),
    check(
      'memberships_role_known',
      sql`${t.role} in ('owner', 'administrator', 'contributor', 'viewer', 'professional', 'support')`,
    ),
    check('memberships_status_known', sql`${t.status} in ('active', 'removed')`),
  ],
);

export const INVITATION_STATUSES = ['pending', 'accepted', 'declined', 'revoked'] as const;
export type InvitationStatus = (typeof INVITATION_STATUSES)[number];

/**
 * FR-007: an invitation is a pending membership bound to an email. It grants nothing until it is
 * accepted (US-008). Only the token's hash is stored. Expiry is a date, not a status, so an expired
 * invitation keeps its history.
 */
export const invitations = pgTable(
  'invitations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    email: text('email').notNull(),
    role: text('role').$type<Role>().notNull(),
    invitedByUserId: uuid('invited_by_user_id')
      .notNull()
      .references(() => users.id),
    tokenHash: text('token_hash').notNull(),
    status: text('status').$type<InvitationStatus>().notNull().default('pending'),
    expiresAt: timestamptz('expires_at').notNull(),
    respondedAt: timestamptz('responded_at'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    /** E31 / FR-306: how many days a professional seat lasts once accepted; only a professional invitation has one. */
    seatDays: integer('seat_days'),
  },
  (t) => [
    uniqueIndex('invitations_token_hash_key').on(t.tokenHash),
    check('invitations_seat_days', sql`(${t.role} = 'professional') = (${t.seatDays} is not null) and (${t.seatDays} is null or ${t.seatDays} between 1 and 365)`),
    // One open invitation per person per space; inviting again refreshes it.
    uniqueIndex('invitations_one_pending').on(t.spaceId, t.email).where(sql`${t.status} = 'pending'`),
    index('invitations_email_idx').on(t.email),
    check('invitations_email_normalized', sql`${t.email} = lower(btrim(${t.email}))`),
    check('invitations_status_known', sql`${t.status} in ('pending', 'accepted', 'declined', 'revoked')`),
    // The owner is never invited, and support access is consent-based, not an invitation.
    check('invitations_role_invitable', sql`${t.role} in ('administrator', 'contributor', 'viewer', 'professional')`),
  ],
);

/**
 * FR-002: a session lives in an httpOnly cookie. Only the token's hash is stored, the expiry
 * is fixed at creation (it never slides), and revocation is a timestamp, not a delete.
 */
export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    tokenHash: text('token_hash').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    expiresAt: timestamptz('expires_at').notNull(),
    revokedAt: timestamptz('revoked_at'),
    revokedReason: text('revoked_reason'),
    /** FR-006: the active space is part of the session. Defaults to the personal space. */
    activeSpaceId: uuid('active_space_id').references(() => spaces.id),
    ip: text('ip'),
    userAgent: text('user_agent'),
  },
  (t) => [
    uniqueIndex('sessions_token_hash_key').on(t.tokenHash),
    index('sessions_user_idx').on(t.userId),
    check(
      'sessions_revoked_reason_known',
      sql`${t.revokedReason} is null or ${t.revokedReason} in ('sign_out', 'sign_out_everywhere', 'password_reset', 'rotated')`,
    ),
  ],
);

/** FR-003: single use, short expiry, stored only as a hash. */
export const passwordResetTokens = pgTable(
  'password_reset_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamptz('expires_at').notNull(),
    usedAt: timestamptz('used_at'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('password_reset_tokens_hash_key').on(t.tokenHash),
    index('password_reset_tokens_user_idx').on(t.userId),
  ],
);

/**
 * Rate-limit ledger (AC-01.3, FR-003). One row per counted event; a limit is a count of rows
 * for a key inside a window. Keys are normalized emails or client IPs, never passwords.
 */
export const authAttempts = pgTable(
  'auth_attempts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kind: text('kind').notNull(),
    key: text('key').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('auth_attempts_lookup_idx').on(t.kind, t.key, t.createdAt),
    check(
      'auth_attempts_kind_known',
      sql`${t.kind} in ('sign_in_failure_email', 'sign_in_failure_ip', 'password_reset_email', 'password_reset_ip', 'password_confirm')`,
    ),
  ],
);

export const ACCOUNT_TYPES = ['asset', 'liability', 'equity', 'income', 'expense'] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

/**
 * FR-025: the containers money actually sits in. Each kind decides how the account posts: a credit
 * card is something you owe (a liability); every other kind is something you have (an asset).
 */
export const MONEY_KINDS = ['cash', 'bank', 'debit_card', 'credit_card', 'savings', 'prepaid', 'payment'] as const;
export type MoneyKind = (typeof MONEY_KINDS)[number];

/**
 * FR-026 / FR-070: who in the space can see an account. Choosing and enforcing these arrives with
 * household privacy (E07); until then every account takes its space's default.
 */
export const ACCOUNT_VISIBILITIES = ['space', 'selected', 'private'] as const;
export type AccountVisibility = (typeof ACCOUNT_VISIBILITIES)[number];

/**
 * FR-021: each space has its own hierarchical chart of accounts, seeded from a template for its kind.
 * A template account carries its `template_key` and no name, so the interface names it in the
 * reader's language; a user-made or renamed account carries a name. Group accounts only organise.
 */
export const accounts = pgTable(
  'accounts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    parentId: uuid('parent_id').references((): AnyPgColumn => accounts.id),
    code: text('code').notNull(),
    type: text('type').$type<AccountType>().notNull(),
    templateKey: text('template_key'),
    name: text('name'),
    isGroup: boolean('is_group').notNull().default(false),
    /** Set on accounts where money sits (FR-025); null on categories such as food or salary. */
    moneyKind: text('money_kind').$type<MoneyKind>(),
    institution: text('institution'),
    visibility: text('visibility').$type<AccountVisibility>().notNull().default('space'),
    /**
     * US-033 / FR-070: whose account it is. A private account is readable by this member only —
     * the database refuses everyone else, whatever their role (FR-071, row-level security).
     */
    ownerUserId: uuid('owner_user_id').references(() => users.id),
    /** Idempotency key of the request that created a user account, so a retry creates nothing. */
    creationKey: text('creation_key'),
    currency: text('currency').notNull(),
    /** FR-022: an account with entries is archived, never deleted. */
    archivedAt: timestamptz('archived_at'),
    /**
     * DEV-027 / FR-045: a category merged into another. Its lines stay where they were posted
     * (entries are immutable); views that total by category count it as the one it joined.
     */
    mergedIntoId: uuid('merged_into_id').references((): AnyPgColumn => accounts.id),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('accounts_space_code_key').on(t.spaceId, t.code),
    index('accounts_space_idx').on(t.spaceId),
    check('accounts_type_known', sql`${t.type} in ('asset', 'liability', 'equity', 'income', 'expense')`),
    check('accounts_named', sql`${t.name} is not null or ${t.templateKey} is not null`),
    check('accounts_merged_is_archived', sql`${t.mergedIntoId} is null or ${t.archivedAt} is not null`),
    check('accounts_not_merged_into_itself', sql`${t.mergedIntoId} is null or ${t.mergedIntoId} <> ${t.id}`),
    check('accounts_currency_iso', sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check(
      'accounts_money_kind_known',
      sql`${t.moneyKind} is null or ${t.moneyKind} in ('cash', 'bank', 'debit_card', 'credit_card', 'savings', 'prepaid', 'payment')`,
    ),
    // FR-025: the kind decides the posting behaviour, and the database holds the two together.
    check(
      'accounts_money_kind_type',
      sql`${t.moneyKind} is null or (${t.moneyKind} = 'credit_card') = (${t.type} = 'liability')`,
    ),
    check('accounts_money_kind_type_assetlike', sql`${t.moneyKind} is null or ${t.type} in ('asset', 'liability')`),
    check('accounts_visibility_known', sql`${t.visibility} in ('space', 'selected', 'private')`),
    check('accounts_restricted_has_owner', sql`${t.visibility} = 'space' or ${t.ownerUserId} is not null`),
    uniqueIndex('accounts_creation_key').on(t.spaceId, t.creationKey).where(sql`${t.creationKey} is not null`),
  ],
);

export const ENTRY_SOURCES = [
  'manual',
  'import',
  'provider',
  'recurring',
  'close',
  'payroll',
  'correction',
  'system',
] as const;
export type EntrySource = (typeof ENTRY_SOURCES)[number];

/** FR-017: why an entry was reversed. Required on every reversal, never on anything else. */
export const REVERSAL_REASONS = ['duplicate', 'wrong_amount', 'wrong_account', 'wrong_date', 'not_mine', 'other'] as const;
export type ReversalReason = (typeof REVERSAL_REASONS)[number];

/**
 * FR-013: the journal entry is the only write path for money (rule 1). It is immutable once
 * written (INV-02) and must balance (INV-01); both are enforced by triggers in migration 0005.
 */
export const journalEntries = pgTable(
  'journal_entries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    entryDate: date('entry_date', { mode: 'string' }).notNull(),
    description: text('description').notNull(),
    /** The space's functional currency; every line amount is in it. */
    currency: text('currency').notNull(),
    source: text('source').$type<EntrySource>().notNull(),
    /** INV-05: unique per space, so a replayed request creates nothing. */
    idempotencyKey: text('idempotency_key').notNull(),
    /** A hash of the request body, to tell an honest replay from a reused key. */
    requestHash: text('request_hash').notNull(),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    reversesEntryId: uuid('reverses_entry_id').references((): AnyPgColumn => journalEntries.id),
    reversalReason: text('reversal_reason').$type<ReversalReason>(),
    reversalNote: text('reversal_note'),
    /**
     * FR-027: a transfer between the space's own money accounts. One action, two lines; it can never
     * be income or spending (INV-06), because both lines sit on money accounts (checked in 0008).
     */
    isTransfer: boolean('is_transfer').notNull().default(false),
    /**
     * FR-024, AC-02.8: an entry touching an account held in another currency records that currency, the
     * rate it was converted at (a decimal string, never a float) and where the rate came from. Its lines
     * stay in the functional currency; each line on the foreign account also keeps its foreign amount.
     */
    transactionCurrency: text('transaction_currency'),
    fxRate: text('fx_rate'),
    rateSource: text('rate_source'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    check(
      'journal_entries_fx_whole',
      sql`(${t.transactionCurrency} is null) = (${t.fxRate} is null) and (${t.transactionCurrency} is null) = (${t.rateSource} is null)`,
    ),
    check('journal_entries_fx_currency', sql`${t.transactionCurrency} is null or (${t.transactionCurrency} ~ '^[A-Z]{3}$' and ${t.transactionCurrency} <> ${t.currency})`),
    check('journal_entries_fx_rate', sql`${t.fxRate} is null or ${t.fxRate} ~ '^(0|[1-9][0-9]{0,6})([.][0-9]{1,6})?$'`),
    check('journal_entries_rate_source', sql`${t.rateSource} is null or length(btrim(${t.rateSource})) > 0`),
    uniqueIndex('journal_entries_idempotency_key').on(t.spaceId, t.idempotencyKey),
    // An entry is reversed at most once; its correction is then visible, never doubled.
    uniqueIndex('journal_entries_one_reversal').on(t.reversesEntryId).where(sql`${t.reversesEntryId} is not null`),
    check(
      'journal_entries_reversal_has_reason',
      sql`(${t.reversesEntryId} is null) = (${t.reversalReason} is null)`,
    ),
    check(
      'journal_entries_reversal_reason_known',
      sql`${t.reversalReason} is null or ${t.reversalReason} in ('duplicate', 'wrong_amount', 'wrong_account', 'wrong_date', 'not_mine', 'other')`,
    ),
    check('journal_entries_note_only_on_reversal', sql`${t.reversalNote} is null or ${t.reversesEntryId} is not null`),
    index('journal_entries_space_date_idx').on(t.spaceId, t.entryDate),
    check(
      'journal_entries_source_known',
      sql`${t.source} in ('manual', 'import', 'provider', 'recurring', 'close', 'payroll', 'correction', 'system')`,
    ),
    check('journal_entries_currency_iso', sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check('journal_entries_description_present', sql`length(btrim(${t.description})) > 0`),
  ],
);

/** FR-014: two or more lines per entry. INV-13: integer minor units, never floating point. */
export const journalLines = pgTable(
  'journal_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    entryId: uuid('entry_id')
      .notNull()
      .references(() => journalEntries.id),
    lineNo: integer('line_no').notNull(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id),
    direction: text('direction').$type<'debit' | 'credit'>().notNull(),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    /**
     * FR-024: on a line of an account held in another currency, the amount in that currency. Set exactly
     * on such lines (migration 0075). Zero on a revaluation, which moves the book value and not the dollars.
     */
    foreignAmountMinor: bigint('foreign_amount_minor', { mode: 'bigint' }),
  },
  (t) => [
    check('journal_lines_foreign_not_negative', sql`${t.foreignAmountMinor} is null or ${t.foreignAmountMinor} >= 0`),
    uniqueIndex('journal_lines_entry_line_key').on(t.entryId, t.lineNo),
    index('journal_lines_account_idx').on(t.accountId),
    check('journal_lines_direction_known', sql`${t.direction} in ('debit', 'credit')`),
    check('journal_lines_amount_positive', sql`${t.amountMinor} > 0`),
  ],
);

export const CASH_COUNT_REASONS = [
  'earlier_miscount',
  'unrecorded_spending',
  'unrecorded_income',
  'change_error',
  'loss_or_theft',
  'other',
] as const;
export type CashCountReason = (typeof CASH_COUNT_REASONS)[number];

/**
 * FR-030 / US-015: counting the cash. A count records what was expected, what was counted and the
 * difference; any difference is posted as its own entry with a reason (RCP-18 / RCP-19), so the
 * account then equals what was counted. Counts are history: append-only (migration 0009).
 */
export const cashCounts = pgTable(
  'cash_counts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id),
    countDate: date('count_date', { mode: 'string' }).notNull(),
    expectedMinor: bigint('expected_minor', { mode: 'bigint' }).notNull(),
    countedMinor: bigint('counted_minor', { mode: 'bigint' }).notNull(),
    varianceMinor: bigint('variance_minor', { mode: 'bigint' }).notNull(),
    reason: text('reason').$type<CashCountReason>(),
    note: text('note'),
    /** US-051: how many of each bill and coin, by value in minor units, when counted that way. */
    denominations: jsonb('denominations').$type<Record<string, number>>(),
    /** The variance entry; null exactly when the count matched. */
    entryId: uuid('entry_id').references(() => journalEntries.id),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    idempotencyKey: text('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('cash_counts_idempotency_key').on(t.spaceId, t.idempotencyKey),
    index('cash_counts_account_idx').on(t.accountId, t.createdAt),
    check('cash_counts_counted_not_negative', sql`${t.countedMinor} >= 0`),
    check('cash_counts_variance_is_difference', sql`${t.varianceMinor} = ${t.countedMinor} - ${t.expectedMinor}`),
    // A difference always has its entry and its reason; a match has neither.
    check('cash_counts_entry_iff_variance', sql`(${t.varianceMinor} = 0) = (${t.entryId} is null)`),
    check('cash_counts_reason_iff_variance', sql`(${t.varianceMinor} = 0) = (${t.reason} is null)`),
    check(
      'cash_counts_reason_known',
      sql`${t.reason} is null or ${t.reason} in ('earlier_miscount', 'unrecorded_spending', 'unrecorded_income', 'change_error', 'loss_or_theft', 'other')`,
    ),
  ],
);

/**
 * FR-034: a hold is a named, dated reduction of available money with an expiry, such as a hotel
 * deposit or a card pre-authorisation. It is never a ledger entry and moves no balance.
 */
export const holds = pgTable(
  'holds',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    /** The account the money is held in, when known. */
    accountId: uuid('account_id').references(() => accounts.id),
    name: text('name').notNull(),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    /** Last day the hold counts, in the space's time zone; from the next day it no longer reduces anything. */
    expiresOn: date('expires_on', { mode: 'string' }).notNull(),
    releasedAt: timestamptz('released_at'),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    idempotencyKey: text('idempotency_key').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('holds_idempotency_key').on(t.spaceId, t.idempotencyKey),
    index('holds_space_idx').on(t.spaceId, t.expiresOn),
    check('holds_amount_positive', sql`${t.amountMinor} > 0`),
    check('holds_name_present', sql`length(btrim(${t.name})) > 0`),
  ],
);

/** FR-037: how sure a piece of income is. Only received income ever reaches the ledger (FR-040). */
export const INCOME_RELIABILITY = ['received', 'expected', 'non_recurring'] as const;
export type IncomeReliability = (typeof INCOME_RELIABILITY)[number];

/** FR-039: each payslip deduction has a type, so the record can feed a tax view later. */
export const DEDUCTION_TYPES = ['income_tax', 'health', 'pension', 'other'] as const;
export type DeductionType = (typeof DEDUCTION_TYPES)[number];

/**
 * US-017 / FR-038: a salary as the payslip states it. Gross, the deductions and net are linked, not
 * independent: net is gross minus the deductions (checked here), the deduction lines sum to
 * `deductions_minor` (checked at commit), and the journal entry carries the same three figures.
 */
export const payslips = pgTable(
  'payslips',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    /** Who paid: the employer as the person writes it. */
    employer: text('employer').notNull(),
    payDate: date('pay_date', { mode: 'string' }).notNull(),
    /** Quick win: a salary, or the Regalía pascual (Christmas salary) — kept apart from the year's taxable pay. */
    kind: text('kind').$type<'salary' | 'christmas_salary'>().notNull().default('salary'),
    reliability: text('reliability').$type<IncomeReliability>().notNull().default('received'),
    /** The income account credited with gross; "Sueldo" unless the person picks another. */
    categoryAccountId: uuid('category_account_id')
      .notNull()
      .references(() => accounts.id),
    /** The money account the net arrived in. */
    depositAccountId: uuid('deposit_account_id')
      .notNull()
      .references(() => accounts.id),
    grossMinor: bigint('gross_minor', { mode: 'bigint' }).notNull(),
    deductionsMinor: bigint('deductions_minor', { mode: 'bigint' }).notNull(),
    netMinor: bigint('net_minor', { mode: 'bigint' }).notNull(),
    entryId: uuid('entry_id')
      .notNull()
      .references(() => journalEntries.id),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    idempotencyKey: text('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('payslips_idempotency_key').on(t.spaceId, t.idempotencyKey),
    uniqueIndex('payslips_entry').on(t.entryId),
    index('payslips_space_date_idx').on(t.spaceId, t.payDate),
    check('payslips_kind_known', sql`${t.kind} in ('salary', 'christmas_salary')`),
    check('payslips_employer_present', sql`length(btrim(${t.employer})) > 0`),
    check('payslips_reliability_known', sql`${t.reliability} in ('received', 'expected', 'non_recurring')`),
    check('payslips_gross_positive', sql`${t.grossMinor} > 0`),
    check('payslips_deductions_not_negative', sql`${t.deductionsMinor} >= 0`),
    check('payslips_net_positive', sql`${t.netMinor} > 0`),
    check('payslips_net_is_gross_less_deductions', sql`${t.netMinor} = ${t.grossMinor} - ${t.deductionsMinor}`),
  ],
);

export const payslipDeductions = pgTable(
  'payslip_deductions',
  {
    payslipId: uuid('payslip_id')
      .notNull()
      .references(() => payslips.id),
    lineNo: integer('line_no').notNull(),
    type: text('type').$type<DeductionType>().notNull(),
    name: text('name').notNull(),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.payslipId, t.lineNo] }),
    check('payslip_deductions_type_known', sql`${t.type} in ('income_tax', 'health', 'pension', 'other')`),
    check('payslip_deductions_name_present', sql`length(btrim(${t.name})) > 0`),
    check('payslip_deductions_amount_positive', sql`${t.amountMinor} > 0`),
  ],
);

/**
 * US-018 / FR-037: income that is not a payslip — a client paying an invoice, a sale, a gift. It
 * records its source and posts one entry (Dr money account, Cr income). A one-off inflow is marked
 * `non_recurring` and is left out of trend comparisons by default (FR-048).
 */
export const incomeRecords = pgTable(
  'income_records',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    /** Who paid: a client, a buyer, a person — as the person writes it. */
    source: text('source').notNull(),
    receivedOn: date('received_on', { mode: 'string' }).notNull(),
    reliability: text('reliability').$type<IncomeReliability>().notNull(),
    categoryAccountId: uuid('category_account_id')
      .notNull()
      .references(() => accounts.id),
    depositAccountId: uuid('deposit_account_id')
      .notNull()
      .references(() => accounts.id),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    note: text('note'),
    entryId: uuid('entry_id')
      .notNull()
      .references(() => journalEntries.id),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    idempotencyKey: text('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('income_records_idempotency_key').on(t.spaceId, t.idempotencyKey),
    uniqueIndex('income_records_entry').on(t.entryId),
    index('income_records_space_date_idx').on(t.spaceId, t.receivedOn),
    check('income_records_source_present', sql`length(btrim(${t.source})) > 0`),
    // Expected income never posts (FR-040), so it is never an income record with an entry.
    check('income_records_reliability_received', sql`${t.reliability} in ('received', 'non_recurring')`),
    check('income_records_amount_positive', sql`${t.amountMinor} > 0`),
  ],
);

/** FR-041: how often a recurring income arrives. `twice_monthly` is the Dominican quincena: the 15th and the last day. */
export const INCOME_CADENCES = ['monthly', 'twice_monthly', 'biweekly'] as const;
export type IncomeCadence = (typeof INCOME_CADENCES)[number];

/**
 * US-019 / FR-041: a recurring income — "Agencia Caribe pays RD$45,000 on the 10th". It generates
 * dated instances; they are worked out from the rule, never stored until settled, so a rule never
 * needs a job to keep it current.
 */
export const incomeRules = pgTable(
  'income_rules',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    source: text('source').notNull(),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    cadence: text('cadence').$type<IncomeCadence>().notNull(),
    /** For `monthly`: the day it arrives; a short month uses its last day. */
    dayOfMonth: integer('day_of_month'),
    startsOn: date('starts_on', { mode: 'string' }).notNull(),
    /** The last day the rule produces instances; null while it runs. */
    endsOn: date('ends_on', { mode: 'string' }),
    categoryAccountId: uuid('category_account_id')
      .notNull()
      .references(() => accounts.id),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    idempotencyKey: text('idempotency_key').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('income_rules_idempotency_key').on(t.spaceId, t.idempotencyKey),
    check('income_rules_source_present', sql`length(btrim(${t.source})) > 0`),
    check('income_rules_amount_positive', sql`${t.amountMinor} > 0`),
    check('income_rules_cadence_known', sql`${t.cadence} in ('monthly', 'twice_monthly', 'biweekly')`),
    check(
      'income_rules_day_iff_monthly',
      sql`(${t.cadence} = 'monthly') = (${t.dayOfMonth} is not null) and (${t.dayOfMonth} is null or ${t.dayOfMonth} between 1 and 31)`,
    ),
    check('income_rules_ends_after_start', sql`${t.endsOn} is null or ${t.endsOn} >= ${t.startsOn}`),
  ],
);

/** What became of an expected amount. `expected` only ever applies to one-offs; rule instances are stored once settled. */
export const EXPECTATION_STATES = ['expected', 'received', 'skipped'] as const;
export type ExpectationState = (typeof EXPECTATION_STATES)[number];

/**
 * US-019 / FR-040: money you expect but do not have. It never posts and never counts as available;
 * it appears in projections only. When it arrives it is marked received and linked to the income
 * record that posted it; when it will not come, it is skipped with a reason.
 */
export const expectedIncome = pgTable(
  'expected_income',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    /** Set for a settled instance of a rule; null for a one-off expectation. */
    ruleId: uuid('rule_id').references(() => incomeRules.id),
    source: text('source').notNull(),
    dueOn: date('due_on', { mode: 'string' }).notNull(),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    categoryAccountId: uuid('category_account_id')
      .notNull()
      .references(() => accounts.id),
    state: text('state').$type<ExpectationState>().notNull(),
    skipReason: text('skip_reason'),
    incomeRecordId: uuid('income_record_id').references(() => incomeRecords.id),
    settledAt: timestamptz('settled_at'),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    idempotencyKey: text('idempotency_key'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('expected_income_idempotency_key').on(t.spaceId, t.idempotencyKey),
    // One settlement per instance of a rule.
    uniqueIndex('expected_income_rule_instance').on(t.ruleId, t.dueOn),
    uniqueIndex('expected_income_record').on(t.incomeRecordId),
    index('expected_income_space_due_idx').on(t.spaceId, t.dueOn),
    check('expected_income_source_present', sql`length(btrim(${t.source})) > 0`),
    check('expected_income_amount_positive', sql`${t.amountMinor} > 0`),
    check('expected_income_state_known', sql`${t.state} in ('expected', 'received', 'skipped')`),
    check('expected_income_rule_settled', sql`${t.ruleId} is null or ${t.state} <> 'expected'`),
    check('expected_income_received_has_record', sql`(${t.state} = 'received') = (${t.incomeRecordId} is not null)`),
    check('expected_income_skipped_has_reason', sql`(${t.state} = 'skipped') = (${t.skipReason} is not null)`),
    check('expected_income_settled_at', sql`(${t.state} = 'expected') = (${t.settledAt} is null)`),
  ],
);

/** Raw bytes, stored in the row: documents are small (receipts) and stay with the data they prove. */
const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => 'bytea',
});

/**
 * FR-124 / INV-15: a document is content-addressed and immutable once uploaded. The same bytes in the
 * same space are one document, however many times they are attached; a replacement is a new document.
 */
export const documents = pgTable(
  'documents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    sha256: text('sha256').notNull(),
    contentType: text('content_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    /** The name it had on the device it came from; shown, never trusted. */
    filename: text('filename').notNull(),
    content: bytea('content').notNull(),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('documents_content_address').on(t.spaceId, t.sha256),
    check('documents_sha256_hex', sql`${t.sha256} ~ '^[0-9a-f]{64}$'`),
    check('documents_size_matches', sql`${t.sizeBytes} = octet_length(${t.content}) and ${t.sizeBytes} > 0`),
    check(
      'documents_type_allowed',
      sql`${t.contentType} in ('image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf')`,
    ),
  ],
);

/**
 * US-020 / FR-042: one purchase — who was paid, when, from which account, and what it was for. One
 * entry posts it: each category line is a debit, the account it was paid from is credited the total.
 */
export const spends = pgTable(
  'spends',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    payee: text('payee'),
    spentOn: date('spent_on', { mode: 'string' }).notNull(),
    /** Cash, a bank, a card — what the money left. A credit card makes it money owed. */
    paymentAccountId: uuid('payment_account_id')
      .notNull()
      .references(() => accounts.id),
    totalMinor: bigint('total_minor', { mode: 'bigint' }).notNull(),
    note: text('note'),
    entryId: uuid('entry_id')
      .notNull()
      .references(() => journalEntries.id),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    idempotencyKey: text('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('spends_idempotency_key').on(t.spaceId, t.idempotencyKey),
    uniqueIndex('spends_entry').on(t.entryId),
    index('spends_space_date_idx').on(t.spaceId, t.spentOn),
    check('spends_total_positive', sql`${t.totalMinor} > 0`),
    check('spends_payee_present', sql`${t.payee} is null or length(btrim(${t.payee})) > 0`),
  ],
);

/** FR-043: what a purchase was for, one line per category. The lines sum exactly to the total (INV-14). */
export const spendLines = pgTable(
  'spend_lines',
  {
    spendId: uuid('spend_id')
      .notNull()
      .references(() => spends.id),
    lineNo: integer('line_no').notNull(),
    categoryAccountId: uuid('category_account_id')
      .notNull()
      .references(() => accounts.id),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.spendId, t.lineNo] }),
    uniqueIndex('spend_lines_one_per_category').on(t.spendId, t.categoryAccountId),
    check('spend_lines_amount_positive', sql`${t.amountMinor} > 0`),
  ],
);

/** A receipt or other evidence attached to a purchase. Attaching is history: it is never undone silently. */
export const spendAttachments = pgTable(
  'spend_attachments',
  {
    spendId: uuid('spend_id')
      .notNull()
      .references(() => spends.id),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    attachedAt: timestamptz('attached_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.spendId, t.documentId] })],
);

/**
 * US-021 / FR-044: money back for a purchase. It posts as a contra to the categories it came from
 * — Dr the account the money returned to, Cr the expense — never as income, and links to the
 * purchase when it is known.
 */
export const refunds = pgTable(
  'refunds',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    /** The purchase it gives money back for; null when that purchase was never recorded. */
    spendId: uuid('spend_id').references(() => spends.id),
    payee: text('payee'),
    refundedOn: date('refunded_on', { mode: 'string' }).notNull(),
    /** Where the money came back: the bank, the cash, or the card it lowers the debt on. */
    depositAccountId: uuid('deposit_account_id')
      .notNull()
      .references(() => accounts.id),
    totalMinor: bigint('total_minor', { mode: 'bigint' }).notNull(),
    note: text('note'),
    entryId: uuid('entry_id')
      .notNull()
      .references(() => journalEntries.id),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    idempotencyKey: text('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('refunds_idempotency_key').on(t.spaceId, t.idempotencyKey),
    uniqueIndex('refunds_entry').on(t.entryId),
    index('refunds_spend_idx').on(t.spendId),
    index('refunds_space_date_idx').on(t.spaceId, t.refundedOn),
    check('refunds_total_positive', sql`${t.totalMinor} > 0`),
    check('refunds_payee_present', sql`${t.payee} is null or length(btrim(${t.payee})) > 0`),
  ],
);

/** Which categories a refund gives back to. The lines sum exactly to the refund (INV-14). */
export const refundLines = pgTable(
  'refund_lines',
  {
    refundId: uuid('refund_id')
      .notNull()
      .references(() => refunds.id),
    lineNo: integer('line_no').notNull(),
    categoryAccountId: uuid('category_account_id')
      .notNull()
      .references(() => accounts.id),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.refundId, t.lineNo] }),
    uniqueIndex('refund_lines_one_per_category').on(t.refundId, t.categoryAccountId),
    check('refund_lines_amount_positive', sql`${t.amountMinor} > 0`),
  ],
);

/**
 * US-022 / FR-046: a budget for one category in one month. A budget is a plan, not a record of what
 * happened, so it can be changed or removed. Unused money carries into the next month only when
 * `rollover` is set — never silently.
 */
export const budgets = pgTable(
  'budgets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    categoryAccountId: uuid('category_account_id')
      .notNull()
      .references(() => accounts.id),
    /** The first day of the budgeted month. */
    month: date('month', { mode: 'string' }).notNull(),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    rollover: boolean('rollover').notNull().default(false),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('budgets_one_per_category_month').on(t.spaceId, t.categoryAccountId, t.month),
    index('budgets_space_month_idx').on(t.spaceId, t.month),
    check('budgets_amount_not_negative', sql`${t.amountMinor} >= 0`),
    check('budgets_month_starts', sql`extract(day from ${t.month}) = 1`),
  ],
);

/** FR-049: the five kinds of obligation. US-023 records the first three; US-024 and US-026 add the others. */
export const OBLIGATION_KINDS = ['one_off', 'recurring_bill', 'subscription', 'instalment_plan', 'informal', 'family_support'] as const;
export type ObligationKind = (typeof OBLIGATION_KINDS)[number];

/** How often an obligation falls due. `once` is a one-off bill: its single date is `startsOn`. */
export const OBLIGATION_CADENCES = ['once', 'monthly', 'twice_monthly', 'biweekly', 'yearly'] as const;
export type ObligationCadence = (typeof OBLIGATION_CADENCES)[number];

/**
 * US-023 / FR-049–FR-051: something dated that will take money out — the light bill on the 15th,
 * Netflix every month, a one-off repair. Its dates are worked out from the schedule (like income
 * rules), so a recurring bill needs no job to generate its month.
 */
export const obligations = pgTable(
  'obligations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    kind: text('kind').$type<ObligationKind>().notNull(),
    payee: text('payee').notNull(),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    /** The expense a payment posts to. */
    categoryAccountId: uuid('category_account_id')
      .notNull()
      .references(() => accounts.id),
    cadence: text('cadence').$type<ObligationCadence>().notNull(),
    /** For `monthly`: the day it falls due; a short month uses its last day. */
    dayOfMonth: integer('day_of_month'),
    startsOn: date('starts_on', { mode: 'string' }).notNull(),
    /** The last day it produces instances; null while it runs. A cancelled subscription gets one. */
    endsOn: date('ends_on', { mode: 'string' }),
    note: text('note'),
    /** US-038 / FR-079: where support to a relative goes, as an ISO 3166 country code, when it goes abroad. */
    destinationCountry: text('destination_country'),
    /** US-024: an instalment plan's debt; paying an instance posts a split repayment. */
    debtId: uuid('debt_id').references((): AnyPgColumn => debts.id),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    idempotencyKey: text('idempotency_key').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('obligations_idempotency_key').on(t.spaceId, t.idempotencyKey),
    index('obligations_space_idx').on(t.spaceId),
    check('obligations_kind_known', sql`${t.kind} in ('one_off', 'recurring_bill', 'subscription', 'instalment_plan', 'informal', 'family_support')`),
    check('obligations_country_iso', sql`${t.destinationCountry} is null or ${t.destinationCountry} ~ '^[A-Z]{2}$'`),
    check('obligations_country_only_support', sql`${t.destinationCountry} is null or ${t.kind} = 'family_support'`),
    check('obligations_cadence_known', sql`${t.cadence} in ('once', 'monthly', 'twice_monthly', 'biweekly', 'yearly')`),
    check('obligations_once_iff_one_off', sql`(${t.kind} = 'one_off') = (${t.cadence} = 'once')`),
    check(
      'obligations_day_iff_monthly',
      sql`(${t.cadence} = 'monthly') = (${t.dayOfMonth} is not null) and (${t.dayOfMonth} is null or ${t.dayOfMonth} between 1 and 31)`,
    ),
    check('obligations_payee_present', sql`length(btrim(${t.payee})) > 0`),
    check('obligations_amount_positive', sql`${t.amountMinor} > 0`),
    // The day before it starts means cancelled before its first date: it never falls due.
    check('obligations_ends_after_start', sql`${t.endsOn} is null or ${t.endsOn} >= ${t.startsOn} - 1`),
    check('obligations_instalment_iff_debt', sql`(${t.kind} = 'instalment_plan') = (${t.debtId} is not null)`),
  ],
);

/** What became of one dated instance. `open` with an amendment is an instance changed but still owed. */
export const INSTANCE_STATES = ['open', 'paid', 'skipped'] as const;
export type InstanceState = (typeof INSTANCE_STATES)[number];

/**
 * FR-051 / FR-058: one instance of an obligation, stored only once something happened to it — it was
 * amended, paid (through the ledger, or reported as paid outside UFE), or skipped with a reason.
 */
export const obligationInstances = pgTable(
  'obligation_instances',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    obligationId: uuid('obligation_id')
      .notNull()
      .references(() => obligations.id),
    /** The scheduled date; it identifies the instance even when the amendment moves it. */
    dueOn: date('due_on', { mode: 'string' }).notNull(),
    amendedAmountMinor: bigint('amended_amount_minor', { mode: 'bigint' }),
    amendedDueOn: date('amended_due_on', { mode: 'string' }),
    state: text('state').$type<InstanceState>().notNull(),
    /**
     * For a paid instance: `ledger` when UFE posted the payment, `user_reported` when it was paid elsewhere,
     * `provider_verified` when a payment provider confirmed it (US-116) — with or without a posting.
     */
    provenance: text('provenance').$type<'ledger' | 'user_reported' | 'provider_verified'>(),
    /** US-116 / FR-264: the provider's confirmation that paid it — only ever a confirmed one (the database checks). */
    confirmationFactId: uuid('confirmation_fact_id').references((): AnyPgColumn => connectionFacts.id),
    spendId: uuid('spend_id').references(() => spends.id),
    /** US-024: for an instalment paid through UFE, the split repayment that paid it. */
    repaymentId: uuid('repayment_id').references((): AnyPgColumn => debtRepayments.id),
    paidOn: date('paid_on', { mode: 'string' }),
    skipReason: text('skip_reason'),
    note: text('note'),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    settledAt: timestamptz('settled_at'),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('obligation_instances_one_per_date').on(t.obligationId, t.dueOn),
    uniqueIndex('obligation_instances_spend').on(t.spendId),
    index('obligation_instances_space_idx').on(t.spaceId, t.dueOn),
    check('obligation_instances_state_known', sql`${t.state} in ('open', 'paid', 'skipped')`),
    check('obligation_instances_amended_positive', sql`${t.amendedAmountMinor} is null or ${t.amendedAmountMinor} > 0`),
    // Paid has its provenance and date; through the ledger it has the purchase, reported has none (AC-05.4).
    check(
      'obligation_instances_paid_shape',
      sql`(${t.state} = 'paid') = (${t.provenance} is not null and ${t.paidOn} is not null)
          and (${t.provenance} is distinct from 'ledger' or ((${t.spendId} is not null) <> (${t.repaymentId} is not null)))
          and (${t.provenance} is distinct from 'user_reported' or (${t.spendId} is null and ${t.repaymentId} is null))
          and ((${t.provenance} is not distinct from 'provider_verified') = (${t.confirmationFactId} is not null))
          and (${t.provenance} is distinct from 'provider_verified' or ${t.spendId} is null or ${t.repaymentId} is null)`,
    ),
    uniqueIndex('obligation_instances_confirmation').on(t.confirmationFactId),
    uniqueIndex('obligation_instances_repayment').on(t.repaymentId),
    check('obligation_instances_provenance_known', sql`${t.provenance} is null or ${t.provenance} in ('ledger', 'user_reported', 'provider_verified')`),
    // AC-05.5: a skip always has its reason, and only a skip has one.
    check('obligation_instances_skip_reason', sql`(${t.state} = 'skipped') = (${t.skipReason} is not null)`),
    check('obligation_instances_settled_at', sql`(${t.state} = 'open') = (${t.settledAt} is null)`),
  ],
);

/**
 * US-024 / FR-052: money owed with a rate — a loan, a car, a credit line. Its balance lives in its own
 * liability account (the ledger is the truth); this row keeps the terms it was taken on.
 */
export const debts = pgTable(
  'debts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    lender: text('lender').notNull(),
    liabilityAccountId: uuid('liability_account_id')
      .notNull()
      .references(() => accounts.id),
    /** What was borrowed. */
    principalMinor: bigint('principal_minor', { mode: 'bigint' }).notNull(),
    /** Yearly rate in basis points: 1850 is 18.50 %. */
    annualRateBps: integer('annual_rate_bps').notNull(),
    feesMinor: bigint('fees_minor', { mode: 'bigint' }).notNull().default(sql`0`),
    termMonths: integer('term_months'),
    minimumPaymentMinor: bigint('minimum_payment_minor', { mode: 'bigint' }),
    paymentDay: integer('payment_day'),
    startsOn: date('starts_on', { mode: 'string' }).notNull(),
    note: text('note'),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    idempotencyKey: text('idempotency_key').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('debts_idempotency_key').on(t.spaceId, t.idempotencyKey),
    uniqueIndex('debts_liability_account').on(t.liabilityAccountId),
    check('debts_lender_present', sql`length(btrim(${t.lender})) > 0`),
    check('debts_principal_positive', sql`${t.principalMinor} > 0`),
    check('debts_rate_range', sql`${t.annualRateBps} between 0 and 100000`),
    check('debts_fees_not_negative', sql`${t.feesMinor} >= 0`),
    check('debts_term_positive', sql`${t.termMonths} is null or ${t.termMonths} between 1 and 600`),
    check('debts_minimum_positive', sql`${t.minimumPaymentMinor} is null or ${t.minimumPaymentMinor} > 0`),
    check('debts_payment_day', sql`${t.paymentDay} is null or ${t.paymentDay} between 1 and 31`),
    check('debts_minimum_iff_day', sql`(${t.minimumPaymentMinor} is null) = (${t.paymentDay} is null)`),
  ],
);

/**
 * FR-053: a repayment, split into principal and interest — always both, never one blended figure.
 * It posts Dr the debt (principal), Dr interest expense (interest and fees), Cr the money account.
 */
export const debtRepayments = pgTable(
  'debt_repayments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    debtId: uuid('debt_id')
      .notNull()
      .references(() => debts.id),
    paidOn: date('paid_on', { mode: 'string' }).notNull(),
    paymentAccountId: uuid('payment_account_id')
      .notNull()
      .references(() => accounts.id),
    totalMinor: bigint('total_minor', { mode: 'bigint' }).notNull(),
    principalMinor: bigint('principal_minor', { mode: 'bigint' }).notNull(),
    interestMinor: bigint('interest_minor', { mode: 'bigint' }).notNull(),
    feeMinor: bigint('fee_minor', { mode: 'bigint' }).notNull(),
    entryId: uuid('entry_id')
      .notNull()
      .references(() => journalEntries.id),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    idempotencyKey: text('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('debt_repayments_idempotency_key').on(t.spaceId, t.idempotencyKey),
    uniqueIndex('debt_repayments_entry').on(t.entryId),
    index('debt_repayments_debt_idx').on(t.debtId, t.paidOn),
    check('debt_repayments_parts_not_negative', sql`${t.principalMinor} >= 0 and ${t.interestMinor} >= 0 and ${t.feeMinor} >= 0`),
    check('debt_repayments_total_positive', sql`${t.totalMinor} > 0`),
    check('debt_repayments_parts_sum', sql`${t.totalMinor} = ${t.principalMinor} + ${t.interestMinor} + ${t.feeMinor}`),
  ],
);

/** FR-057: which way an informal agreement runs. */
export const AGREEMENT_DIRECTIONS = ['i_owe', 'owed_to_me'] as const;
export type AgreementDirection = (typeof AGREEMENT_DIRECTIONS)[number];

/**
 * US-026 / FR-056, FR-057: money between people — your sister lent you RD$10,000 until the 30th, you
 * lent Pedro RD$5,000. No interest by default. What is owed lives in an account of its own: a payable
 * (liability) when you owe, a receivable (asset, not money) when you are owed.
 */
export const informalAgreements = pgTable(
  'informal_agreements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    direction: text('direction').$type<AgreementDirection>().notNull(),
    counterparty: text('counterparty').notNull(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    startedOn: date('started_on', { mode: 'string' }).notNull(),
    /** When it was promised back. People renegotiate, so it can move; `promiseChanges` counts how often. */
    promisedOn: date('promised_on', { mode: 'string' }).notNull(),
    promiseChanges: integer('promise_changes').notNull().default(0),
    note: text('note'),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    idempotencyKey: text('idempotency_key').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('informal_agreements_idempotency_key').on(t.spaceId, t.idempotencyKey),
    uniqueIndex('informal_agreements_account').on(t.accountId),
    check('informal_agreements_direction_known', sql`${t.direction} in ('i_owe', 'owed_to_me')`),
    check('informal_agreements_counterparty_present', sql`length(btrim(${t.counterparty})) > 0`),
    check('informal_agreements_amount_positive', sql`${t.amountMinor} > 0`),
    check('informal_agreements_promise_after_start', sql`${t.promisedOn} >= ${t.startedOn}`),
  ],
);

/** A payment on an informal agreement, whole or in part. It posts through the ledger and is history. */
export const informalSettlements = pgTable(
  'informal_settlements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    agreementId: uuid('agreement_id')
      .notNull()
      .references(() => informalAgreements.id),
    settledOn: date('settled_on', { mode: 'string' }).notNull(),
    moneyAccountId: uuid('money_account_id')
      .notNull()
      .references(() => accounts.id),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    entryId: uuid('entry_id')
      .notNull()
      .references(() => journalEntries.id),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    idempotencyKey: text('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('informal_settlements_idempotency_key').on(t.spaceId, t.idempotencyKey),
    uniqueIndex('informal_settlements_entry').on(t.entryId),
    index('informal_settlements_agreement_idx').on(t.agreementId),
    check('informal_settlements_amount_positive', sql`${t.amountMinor} > 0`),
  ],
);

/**
 * US-027: what each person has already been told is coming due, so a reminder is sent once per item
 * and kind — once while it is coming, once if it passes unpaid — never every morning.
 */
export const dueReminders = pgTable(
  'due_reminders',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    /** `o:<obligation>:<scheduled date>` or `a:<agreement>:<promise date>`. */
    itemKey: text('item_key').notNull(),
    kind: text('kind').$type<'soon' | 'late'>().notNull(),
    sentAt: timestamptz('sent_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.itemKey, t.kind] }),
    check('due_reminders_kind_known', sql`${t.kind} in ('soon', 'late')`),
  ],
);

/** FR-059: where a goal stands. */
export const GOAL_STATUSES = ['active', 'paused', 'achieved', 'abandoned'] as const;
export type GoalStatus = (typeof GOAL_STATUSES)[number];

/**
 * US-028 / FR-059: something you are saving toward — a target amount by a date you chose, optionally
 * tied to the account the money sits in (US-029 measures progress from that account's balance). Its
 * name, target and date can change; every change and every change of status is kept as an event.
 */
/** US-030: an emergency fund's target is months of the space's own commitments, not a typed amount. */
export const GOAL_KINDS = ['custom', 'emergency_fund'] as const;
export type GoalKind = (typeof GOAL_KINDS)[number];

export const goals = pgTable(
  'goals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    name: text('name').notNull(),
    kind: text('kind').$type<GoalKind>().notNull().default('custom'),
    /** Emergency fund only: how many months of commitments it should cover (FR-062). */
    months: integer('months'),
    /** For an emergency fund, the figure when last written; the view derives it afresh each time. */
    targetMinor: bigint('target_minor', { mode: 'bigint' }).notNull(),
    targetDate: date('target_date', { mode: 'string' }).notNull(),
    /** The money account the savings live in; never a credit card. */
    linkedAccountId: uuid('linked_account_id').references(() => accounts.id),
    status: text('status').$type<GoalStatus>().notNull().default('active'),
    note: text('note'),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    idempotencyKey: text('idempotency_key').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('goals_idempotency_key').on(t.spaceId, t.idempotencyKey),
    index('goals_space_idx').on(t.spaceId),
    check('goals_name_present', sql`length(btrim(${t.name})) > 0`),
    check('goals_target_positive', sql`${t.targetMinor} > 0`),
    check('goals_status_known', sql`${t.status} in ('active', 'paused', 'achieved', 'abandoned')`),
    check('goals_kind_known', sql`${t.kind} in ('custom', 'emergency_fund')`),
    check('goals_months_iff_emergency', sql`(${t.kind} = 'emergency_fund') = (${t.months} is not null)`),
    check('goals_months_range', sql`${t.months} is null or ${t.months} between 1 and 24`),
  ],
);

/** What happened to a goal, in order. FR-063 / AC-06.6: a pause keeps its reason and stays in the record. */
export const GOAL_EVENT_KINDS = ['created', 'edited', 'paused', 'resumed', 'achieved', 'abandoned', 'reopened'] as const;
export type GoalEventKind = (typeof GOAL_EVENT_KINDS)[number];

export const goalEvents = pgTable(
  'goal_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Keeps the history in the order it happened, even when two events share a timestamp. */
    seq: bigint('seq', { mode: 'number' }).generatedAlwaysAsIdentity(),
    goalId: uuid('goal_id')
      .notNull()
      .references(() => goals.id),
    kind: text('kind').$type<GoalEventKind>().notNull(),
    reason: text('reason'),
    /** For `edited`: each changed field with what it was and what it became. */
    changes: jsonb('changes').$type<Record<string, [unknown, unknown]>>(),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    at: timestamptz('at').notNull().defaultNow(),
  },
  (t) => [
    index('goal_events_goal_idx').on(t.goalId, t.at),
    check('goal_events_kind_known', sql`${t.kind} in ('created', 'edited', 'paused', 'resumed', 'achieved', 'abandoned', 'reopened')`),
    check('goal_events_pause_has_reason', sql`${t.kind} <> 'paused' or length(btrim(coalesce(${t.reason}, ''))) > 0`),
  ],
);

export type User = typeof users.$inferSelect;
export type Hold = typeof holds.$inferSelect;
export type Payslip = typeof payslips.$inferSelect;
export type PayslipDeduction = typeof payslipDeductions.$inferSelect;
export type IncomeRecord = typeof incomeRecords.$inferSelect;
export type IncomeRule = typeof incomeRules.$inferSelect;
export type ExpectedIncome = typeof expectedIncome.$inferSelect;
export type DocumentRow = typeof documents.$inferSelect;
export type Spend = typeof spends.$inferSelect;
export type SpendLine = typeof spendLines.$inferSelect;
export type Refund = typeof refunds.$inferSelect;
export type Budget = typeof budgets.$inferSelect;
export type Obligation = typeof obligations.$inferSelect;
export type ObligationInstance = typeof obligationInstances.$inferSelect;
export type Debt = typeof debts.$inferSelect;
export type DebtRepayment = typeof debtRepayments.$inferSelect;
export type InformalAgreement = typeof informalAgreements.$inferSelect;
export type InformalSettlement = typeof informalSettlements.$inferSelect;
export type Goal = typeof goals.$inferSelect;
export type GoalEvent = typeof goalEvents.$inferSelect;
export type CashCount = typeof cashCounts.$inferSelect;
export type Account = typeof accounts.$inferSelect;
export type JournalEntry = typeof journalEntries.$inferSelect;
export type JournalLine = typeof journalLines.$inferSelect;
export type EmailVerificationToken = typeof emailVerificationTokens.$inferSelect;
export type Session = typeof sessions.$inferSelect;
export type PasswordResetToken = typeof passwordResetTokens.$inferSelect;
export type Space = typeof spaces.$inferSelect;
export type Membership = typeof memberships.$inferSelect;
export type Invitation = typeof invitations.$inferSelect;

/** US-031 / FR-064: what kind of thing an asset is. */
export const ASSET_CATEGORIES = ['real_estate', 'vehicle', 'equipment', 'electronics', 'furniture', 'jewelry', 'other'] as const;
export type AssetCategory = (typeof ASSET_CATEGORIES)[number];

/**
 * US-031 / FR-064: something owned that is not money in an account — a house, a car, a machine.
 * What it is worth is never stored here: only its dated valuations say that.
 */
export const assets = pgTable(
  'assets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    description: text('description').notNull(),
    category: text('category').$type<AssetCategory>().notNull(),
    acquiredOn: date('acquired_on', { mode: 'string' }).notNull(),
    /** What it cost when acquired; null when it was a gift or inherited. Not a valuation. */
    costMinor: bigint('cost_minor', { mode: 'bigint' }),
    note: text('note'),
    /** US-032: sold, given away or lost — from this day on it is no longer owned. */
    disposedOn: date('disposed_on', { mode: 'string' }),
    disposalNote: text('disposal_note'),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    idempotencyKey: text('idempotency_key').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('assets_idempotency_key').on(t.spaceId, t.idempotencyKey),
    index('assets_space_idx').on(t.spaceId),
    check('assets_description_present', sql`length(btrim(${t.description})) > 0`),
    check('assets_category_known', sql`${t.category} in ('real_estate', 'vehicle', 'equipment', 'electronics', 'furniture', 'jewelry', 'other')`),
    check('assets_cost_not_negative', sql`${t.costMinor} is null or ${t.costMinor} >= 0`),
    check('assets_disposal_note_needs_disposal', sql`${t.disposalNote} is null or ${t.disposedOn} is not null`),
    check('assets_disposed_after_acquired', sql`${t.disposedOn} is null or ${t.disposedOn} >= ${t.acquiredOn}`),
  ],
);

/** FR-065: on what a valuation rests. */
export const VALUATION_BASES = ['estimate', 'purchase_document', 'appraisal'] as const;
export type ValuationBasis = (typeof VALUATION_BASES)[number];

/**
 * FR-065: what an asset was worth on a date, and on what basis. Valuations are history: a new one is
 * added, none is changed or removed, and the latest by date is the asset's current value.
 */
export const assetValuations = pgTable(
  'asset_valuations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Orders two valuations of the same date by when they were recorded. */
    seq: bigint('seq', { mode: 'number' }).generatedAlwaysAsIdentity(),
    assetId: uuid('asset_id')
      .notNull()
      .references(() => assets.id),
    valuedOn: date('valued_on', { mode: 'string' }).notNull(),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    basis: text('basis').$type<ValuationBasis>().notNull(),
    note: text('note'),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    idempotencyKey: text('idempotency_key').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('asset_valuations_idempotency_key').on(t.assetId, t.idempotencyKey),
    index('asset_valuations_asset_idx').on(t.assetId, t.valuedOn),
    check('asset_valuations_amount_not_negative', sql`${t.amountMinor} >= 0`),
    check('asset_valuations_basis_known', sql`${t.basis} in ('estimate', 'purchase_document', 'appraisal')`),
  ],
);

/** FR-065: the document a valuation rests on — an invoice, an appraisal report. Never detached silently. */
export const valuationEvidence = pgTable(
  'valuation_evidence',
  {
    valuationId: uuid('valuation_id')
      .notNull()
      .references(() => assetValuations.id),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    attachedAt: timestamptz('attached_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.valuationId, t.documentId] })],
);

export type Asset = typeof assets.$inferSelect;
export type AssetValuation = typeof assetValuations.$inferSelect;

/**
 * US-033 / AC-07.8: a request refused because what it named is private to someone else. Written by
 * the API, never changed or removed; who tried, in which space, what, and when.
 */
export const accessAudit = pgTable(
  'access_audit',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').references(() => users.id),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    /** What was asked for: 'account', 'entry', the 'space' itself, or — for E31's seats — the 'seat' (a membership). */
    targetKind: text('target_kind').notNull(),
    targetId: uuid('target_id').notNull(),
    /** What the request tried: read, post, archive… — or, for a seat, what happened to it. */
    action: text('action').notNull(),
    /** A refusal; or, for a professional seat (E31 / AC-31.2), its grant, extension, expiry or revocation. */
    outcome: text('outcome').notNull().default('refused'),
    /** For a seat: when it ends (granted, extended) or ended (expired). */
    seatExpiresAt: timestamptz('seat_expires_at'),
    at: timestamptz('at').notNull().defaultNow(),
  },
  (t) => [
    index('access_audit_space_idx').on(t.spaceId, t.at),
    // A seat's expiry is written once, on the first request after it ends.
    uniqueIndex('access_audit_seat_expired_once').on(t.targetId, t.seatExpiresAt).where(sql`${t.outcome} = 'expired'`),
    check('access_audit_target_known', sql`${t.targetKind} in ('account', 'entry', 'space', 'seat')`),
    check('access_audit_outcome_known', sql`${t.outcome} in ('refused', 'granted', 'extended', 'expired', 'revoked')`),
  ],
);

/**
 * US-034 / FR-070: the members a "selected" account is shared with, chosen by its owner. Its owner and
 * these members read it; no one else, at any role. The list starts empty (FR-069).
 */
export const accountShares = pgTable(
  'account_shares',
  {
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    sharedByUserId: uuid('shared_by_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.userId] }), index('account_shares_user_idx').on(t.userId)],
);

/**
 * US-035 / FR-074: what the household owes each member who paid for it, as an account of its own —
 * "Debemos a Ana". Household-wide, so every member sees what is owed and to whom.
 */
export const memberPayableAccounts = pgTable(
  'member_payable_accounts',
  {
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.spaceId, t.userId] }), uniqueIndex('member_payable_accounts_account_key').on(t.accountId)],
);

/**
 * US-035 / FR-074, AC-07.3: a household bill a member paid with their own money. The household's
 * expense, and a payable to the member — never an expense of the member's.
 */
export const memberAdvances = pgTable(
  'member_advances',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    memberUserId: uuid('member_user_id')
      .notNull()
      .references(() => users.id),
    categoryAccountId: uuid('category_account_id')
      .notNull()
      .references(() => accounts.id),
    description: text('description').notNull(),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    paidOn: date('paid_on', { mode: 'string' }).notNull(),
    entryId: uuid('entry_id')
      .notNull()
      .references(() => journalEntries.id),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    idempotencyKey: text('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('member_advances_idempotency_key').on(t.spaceId, t.idempotencyKey),
    index('member_advances_member_idx').on(t.spaceId, t.memberUserId),
    check('member_advances_amount_positive', sql`${t.amountMinor} > 0`),
    check('member_advances_description_present', sql`length(btrim(${t.description})) > 0`),
  ],
);

/**
 * US-035 / FR-075, AC-07.4: the household paying a member back. Household money falls and the payable
 * clears; it is income to nobody.
 */
export const memberReimbursements = pgTable(
  'member_reimbursements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    memberUserId: uuid('member_user_id')
      .notNull()
      .references(() => users.id),
    fromAccountId: uuid('from_account_id')
      .notNull()
      .references(() => accounts.id),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    settledOn: date('settled_on', { mode: 'string' }).notNull(),
    entryId: uuid('entry_id')
      .notNull()
      .references(() => journalEntries.id),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    idempotencyKey: text('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('member_reimbursements_idempotency_key').on(t.spaceId, t.idempotencyKey),
    index('member_reimbursements_member_idx').on(t.spaceId, t.memberUserId),
    check('member_reimbursements_amount_positive', sql`${t.amountMinor} > 0`),
  ],
);

export type MemberAdvance = typeof memberAdvances.$inferSelect;
export type MemberReimbursement = typeof memberReimbursements.$inferSelect;

/**
 * US-036 / FR-073: each member's contributions to the household from outside its books, as an equity
 * account of its own — "Aportes de Ana". Household-wide: what each one has put in is not hidden.
 */
export const memberContributionAccounts = pgTable(
  'member_contribution_accounts',
  {
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.spaceId, t.userId] }), uniqueIndex('member_contribution_accounts_account_key').on(t.accountId)],
);

/**
 * US-036 / FR-073: money a member put into the household. A transfer into a household account —
 * from the member's own shared account, or from outside the household's books — and never the
 * household's income.
 */
export const memberContributions = pgTable(
  'member_contributions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    memberUserId: uuid('member_user_id')
      .notNull()
      .references(() => users.id),
    toAccountId: uuid('to_account_id')
      .notNull()
      .references(() => accounts.id),
    /** The member's own account it came from; null when it came from outside the household's books. */
    fromAccountId: uuid('from_account_id').references(() => accounts.id),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    contributedOn: date('contributed_on', { mode: 'string' }).notNull(),
    note: text('note'),
    entryId: uuid('entry_id')
      .notNull()
      .references(() => journalEntries.id),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    idempotencyKey: text('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('member_contributions_idempotency_key').on(t.spaceId, t.idempotencyKey),
    index('member_contributions_member_idx').on(t.spaceId, t.memberUserId, t.contributedOn),
    check('member_contributions_amount_positive', sql`${t.amountMinor} > 0`),
  ],
);

export type MemberContribution = typeof memberContributions.$inferSelect;

/** US-037 / FR-078: how a dependent is related to the household. */
export const DEPENDENT_RELATIONSHIPS = ['child', 'parent', 'grandparent', 'sibling', 'other_relative', 'other'] as const;
export type DependentRelationship = (typeof DEPENDENT_RELATIONSHIPS)[number];

/**
 * US-037 / FR-078: someone whose costs the household carries — a child, a parent. A name and a
 * relationship; never an identity document.
 */
export const dependents = pgTable(
  'dependents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    name: text('name').notNull(),
    relationship: text('relationship').$type<DependentRelationship>().notNull(),
    note: text('note'),
    archivedAt: timestamptz('archived_at'),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    idempotencyKey: text('idempotency_key').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('dependents_idempotency_key').on(t.spaceId, t.idempotencyKey),
    index('dependents_space_idx').on(t.spaceId),
    check('dependents_name_present', sql`length(btrim(${t.name})) > 0`),
    check('dependents_relationship_known', sql`${t.relationship} in ('child', 'parent', 'grandparent', 'sibling', 'other_relative', 'other')`),
  ],
);

/**
 * US-037 / FR-078: a spending category whose costs belong to a dependent. A category belongs to one
 * dependent at most, so no cost is counted twice.
 */
export const dependentCategories = pgTable(
  'dependent_categories',
  {
    dependentId: uuid('dependent_id')
      .notNull()
      .references(() => dependents.id),
    categoryAccountId: uuid('category_account_id')
      .notNull()
      .references(() => accounts.id),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.dependentId, t.categoryAccountId] }), uniqueIndex('dependent_categories_category_key').on(t.categoryAccountId)],
);

export type Dependent = typeof dependents.$inferSelect;

/**
 * US-039 / FR-076, FR-077: who a household bill belongs to, and in what share. Recording the same bill
 * twice adds a member here instead of a second obligation; the shares always add up to the whole.
 */
export const obligationShares = pgTable(
  'obligation_shares',
  {
    obligationId: uuid('obligation_id')
      .notNull()
      .references(() => obligations.id),
    memberUserId: uuid('member_user_id')
      .notNull()
      .references(() => users.id),
    /** Basis points of the bill: 10000 is all of it. */
    shareBps: integer('share_bps').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.obligationId, t.memberUserId] }), check('obligation_shares_bps_range', sql`${t.shareBps} between 1 and 10000`)],
);

/** US-039 / FR-076: what each member owes the household for their shares — "Luis debe al hogar". */
export const memberReceivableAccounts = pgTable(
  'member_receivable_accounts',
  {
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.spaceId, t.userId] }), uniqueIndex('member_receivable_accounts_account_key').on(t.accountId)],
);

/**
 * US-039 / AC-07.6: a member's share of a shared bill the household paid, carried as a receivable —
 * Dr what they owe the household · Cr their contribution. Household spending counts the bill once.
 */
export const shareCharges = pgTable(
  'share_charges',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    obligationId: uuid('obligation_id')
      .notNull()
      .references(() => obligations.id),
    dueOn: date('due_on', { mode: 'string' }).notNull(),
    memberUserId: uuid('member_user_id')
      .notNull()
      .references(() => users.id),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    entryId: uuid('entry_id')
      .notNull()
      .references(() => journalEntries.id),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('share_charges_instance_member').on(t.obligationId, t.dueOn, t.memberUserId),
    check('share_charges_amount_positive', sql`${t.amountMinor} > 0`),
  ],
);

/** US-039: a member paying their share in. Household money rises and what they owe clears; no income. */
export const shareSettlements = pgTable(
  'share_settlements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    memberUserId: uuid('member_user_id')
      .notNull()
      .references(() => users.id),
    toAccountId: uuid('to_account_id')
      .notNull()
      .references(() => accounts.id),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    settledOn: date('settled_on', { mode: 'string' }).notNull(),
    entryId: uuid('entry_id')
      .notNull()
      .references(() => journalEntries.id),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    idempotencyKey: text('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('share_settlements_idempotency_key').on(t.spaceId, t.idempotencyKey),
    check('share_settlements_amount_positive', sql`${t.amountMinor} > 0`),
  ],
);

/**
 * US-041 / FR-083: someone a business sells to on credit. Their history is their invoices.
 */
export const customers = pgTable(
  'customers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    name: text('name').notNull(),
    /** RNC (9 digits) or cédula (11), when the customer has one; digits only. */
    taxId: text('tax_id'),
    email: text('email'),
    phone: text('phone'),
    address: text('address'),
    /** Days from an invoice's date to when it falls due, unless the invoice says otherwise. */
    creditTermsDays: integer('credit_terms_days').notNull().default(30),
    note: text('note'),
    archivedAt: timestamptz('archived_at'),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    idempotencyKey: text('idempotency_key').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('customers_idempotency_key').on(t.spaceId, t.idempotencyKey),
    index('customers_space_idx').on(t.spaceId),
    check('customers_name_present', sql`length(btrim(${t.name})) > 0`),
    check('customers_tax_id_digits', sql`${t.taxId} is null or ${t.taxId} ~ '^([0-9]{9}|[0-9]{11})$'`),
    check('customers_terms_range', sql`${t.creditTermsDays} between 0 and 365`),
  ],
);

/** US-041 / FR-086: where an invoice stands. A cash sale is paid when it is made. */
export const SALE_STATES = ['open', 'part_paid', 'paid', 'written_off', 'cancelled'] as const;
export type SaleState = (typeof SALE_STATES)[number];

/**
 * US-041 / FR-085, FR-086: a sale. A credit sale is an invoice — revenue and a receivable, no cash; a
 * cash sale is revenue and cash, no receivable. Revenue and cash are never confused.
 */
/** US-047 / FR-095: a tracked item has stock; a service-only one is sold but never counted. */
export const ITEM_KINDS = ['tracked', 'service'] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];

/** US-047 / FR-095: something a business buys or sells — with a unit, a cost and a sale price. */
export const items = pgTable(
  'items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    name: text('name').notNull(),
    /** How it is counted: unidad, libra, caja, galón… */
    unit: text('unit').notNull(),
    kind: text('kind').$type<ItemKind>().notNull(),
    /** The owner's reference cost per unit. Stock is valued from what was actually paid (FR-098). */
    costMinor: bigint('cost_minor', { mode: 'bigint' }).notNull().default(sql`0`),
    /** The usual sale price per unit; a sale may charge another. */
    priceMinor: bigint('price_minor', { mode: 'bigint' }).notNull().default(sql`0`),
    /** US-122 / FR-281: the class whose valuation method costs it; none takes the method for items without a class. */
    classId: uuid('class_id').references((): AnyPgColumn => itemClasses.id),
    archivedAt: timestamptz('archived_at'),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    idempotencyKey: text('idempotency_key').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('items_idempotency_key').on(t.spaceId, t.idempotencyKey),
    uniqueIndex('items_name_key').on(t.spaceId, sql`lower(${t.name})`),
    check('items_kind_known', sql`${t.kind} in ('tracked', 'service')`),
    check('items_cost_not_negative', sql`${t.costMinor} >= 0`),
    check('items_price_not_negative', sql`${t.priceMinor} >= 0`),
    check('items_name_present', sql`length(btrim(${t.name})) > 0`),
    check('items_unit_present', sql`length(btrim(${t.unit})) > 0`),
  ],
);
export type Item = typeof items.$inferSelect;

export const sales = pgTable(
  'sales',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    kind: text('kind').$type<'cash' | 'credit'>().notNull(),
    /** Required on credit; optional on a cash sale. */
    customerId: uuid('customer_id').references(() => customers.id),
    /** The invoice or receipt reference: typed (an NCF, say) or numbered by UFE. */
    reference: text('reference').notNull(),
    soldOn: date('sold_on', { mode: 'string' }).notNull(),
    /** Credit only: when it falls due. */
    dueOn: date('due_on', { mode: 'string' }),
    /** Cash only: the money account it came into. */
    moneyAccountId: uuid('money_account_id').references(() => accounts.id),
    /** US-043 / FR-088: when the customer says they will pay. Shown beside ageing; never changes the bucket. */
    promisedOn: date('promised_on', { mode: 'string' }),
    /** How many times the promise date was set or moved — a moved promise stays visible. */
    promiseChanges: integer('promise_changes').notNull().default(0),
    totalMinor: bigint('total_minor', { mode: 'bigint' }).notNull(),
    /** Quick win: the ITBIS within the total — the total is what the customer owes, tax included. */
    itbisMinor: bigint('itbis_minor', { mode: 'bigint' }).notNull().default(sql`0`),
    /** The ITBIS rule set the rates were drawn from; null when no line carried a rate. */
    itbisRuleSetId: uuid('itbis_rule_set_id').references(() => ruleSets.id),
    /** E16 / FR-178: the tax profile in force when ITBIS was charged — its category and identifier, as they were. */
    taxProfileId: uuid('tax_profile_id').references((): AnyPgColumn => taxProfiles.id),
    state: text('state').$type<SaleState>().notNull(),
    note: text('note'),
    entryId: uuid('entry_id')
      .notNull()
      .references(() => journalEntries.id),
    /** US-047 / FR-096: the cost of the tracked goods sold — the second entry of the same operation. */
    cogsEntryId: uuid('cogs_entry_id').references(() => journalEntries.id),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    idempotencyKey: text('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('sales_itbis', sql`${t.itbisMinor} >= 0 and ${t.itbisMinor} < ${t.totalMinor} and (${t.itbisMinor} = 0 or ${t.itbisRuleSetId} is not null)`),
    uniqueIndex('sales_idempotency_key').on(t.spaceId, t.idempotencyKey),
    uniqueIndex('sales_reference_key').on(t.spaceId, t.reference),
    index('sales_customer_idx').on(t.spaceId, t.customerId),
    index('sales_space_sold_idx').on(t.spaceId, t.soldOn),
    check('sales_kind_known', sql`${t.kind} in ('cash', 'credit')`),
    check('sales_state_known', sql`${t.state} in ('open', 'part_paid', 'paid', 'written_off', 'cancelled')`),
    check('sales_total_positive', sql`${t.totalMinor} > 0`),
    check(
      'sales_credit_shape',
      sql`(${t.kind} = 'credit' and ${t.customerId} is not null and ${t.dueOn} is not null and ${t.moneyAccountId} is null) or (${t.kind} = 'cash' and ${t.dueOn} is null and ${t.moneyAccountId} is not null)`,
    ),
    check('sales_due_after_sold', sql`${t.dueOn} is null or ${t.dueOn} >= ${t.soldOn}`),
    check('sales_cash_is_paid', sql`${t.kind} = 'credit' or ${t.state} = 'paid'`),
    check('sales_reference_present', sql`length(btrim(${t.reference})) > 0`),
    check('sales_promise_only_credit', sql`${t.promisedOn} is null or (${t.kind} = 'credit' and ${t.promisedOn} >= ${t.soldOn})`),
  ],
);

/** US-041 / FR-086: what was sold — quantity (to the thousandth) times price, to an income account. */
export const saleLines = pgTable(
  'sale_lines',
  {
    saleId: uuid('sale_id')
      .notNull()
      .references(() => sales.id),
    lineNo: integer('line_no').notNull(),
    description: text('description').notNull(),
    /** Thousandths of a unit: 1500 is one and a half. */
    quantityMilli: bigint('quantity_milli', { mode: 'bigint' }).notNull(),
    unitPriceMinor: bigint('unit_price_minor', { mode: 'bigint' }).notNull(),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    /** Quick win: the line's ITBIS treatment, the rate it took (basis points) and the tax on `amountMinor`, which is net. Null treatment: none was given. */
    itbisTreatment: text('itbis_treatment').$type<ItbisTreatment>(),
    itbisBp: integer('itbis_bp'),
    itbisMinor: bigint('itbis_minor', { mode: 'bigint' }).notNull().default(sql`0`),
    revenueAccountId: uuid('revenue_account_id')
      .notNull()
      .references(() => accounts.id),
    /** US-047: the item sold, when it is one; a tracked item leaves stock at its average cost. */
    itemId: uuid('item_id').references(() => items.id),
  },
  (t) => [
    check('sale_lines_itbis', sql`(${t.itbisTreatment} is null or ${t.itbisTreatment} in ('general', 'reduced', 'exempt', 'zero')) and coalesce(${t.itbisTreatment} in ('general', 'reduced'), false) = (${t.itbisBp} is not null) and (${t.itbisBp} is not null or ${t.itbisMinor} = 0) and ${t.itbisMinor} >= 0`),
    primaryKey({ columns: [t.saleId, t.lineNo] }),
    check('sale_lines_quantity_positive', sql`${t.quantityMilli} > 0`),
    check('sale_lines_price_not_negative', sql`${t.unitPriceMinor} >= 0`),
    check('sale_lines_amount_not_negative', sql`${t.amountMinor} >= 0`),
    check('sale_lines_description_present', sql`length(btrim(${t.description})) > 0`),
  ],
);

export type Customer = typeof customers.$inferSelect;
export type Sale = typeof sales.$inferSelect;

/**
 * US-042 / FR-087, FR-094: money received against an invoice. It reduces the receivable and raises
 * cash, leaving the invoice open with an exact remainder; an early-settlement discount is its own
 * amount, never netted silently into what was paid.
 */
export const salePayments = pgTable(
  'sale_payments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    saleId: uuid('sale_id')
      .notNull()
      .references(() => sales.id),
    paidOn: date('paid_on', { mode: 'string' }).notNull(),
    /** What came in as money. */
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    /** An early-settlement discount granted with it; zero when none. */
    discountMinor: bigint('discount_minor', { mode: 'bigint' }).notNull().default(sql`0`),
    moneyAccountId: uuid('money_account_id')
      .notNull()
      .references(() => accounts.id),
    note: text('note'),
    entryId: uuid('entry_id')
      .notNull()
      .references(() => journalEntries.id),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    idempotencyKey: text('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('sale_payments_idempotency_key').on(t.spaceId, t.idempotencyKey),
    index('sale_payments_sale_idx').on(t.saleId),
    check('sale_payments_amount_positive', sql`${t.amountMinor} > 0`),
    check('sale_payments_discount_not_negative', sql`${t.discountMinor} >= 0`),
  ],
);

/** US-044 / FR-084: someone a business buys from on credit. Their history is their bills. */
export const suppliers = pgTable(
  'suppliers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    name: text('name').notNull(),
    taxId: text('tax_id'),
    email: text('email'),
    phone: text('phone'),
    address: text('address'),
    /** Days from a bill's date to when it falls due, unless the bill says otherwise. */
    paymentTermsDays: integer('payment_terms_days').notNull().default(30),
    note: text('note'),
    archivedAt: timestamptz('archived_at'),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    idempotencyKey: text('idempotency_key').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('suppliers_idempotency_key').on(t.spaceId, t.idempotencyKey),
    index('suppliers_space_idx').on(t.spaceId),
    check('suppliers_name_present', sql`length(btrim(${t.name})) > 0`),
    check('suppliers_tax_id_digits', sql`${t.taxId} is null or ${t.taxId} ~ '^([0-9]{9}|[0-9]{11})$'`),
    check('suppliers_terms_range', sql`${t.paymentTermsDays} between 0 and 365`),
  ],
);

/** US-044 / FR-089: where a supplier bill stands. */
export const BILL_STATES = ['open', 'part_paid', 'paid', 'cancelled'] as const;
export type BillState = (typeof BILL_STATES)[number];

/**
 * US-044 / FR-089, AC-08.4: a supplier's bill. It posts the expense and a payable with no cash
 * effect; paying it is a separate operation that reduces both cash and the payable.
 */
export const supplierBills = pgTable(
  'supplier_bills',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    supplierId: uuid('supplier_id')
      .notNull()
      .references(() => suppliers.id),
    /** The supplier's own number for it — an NCF, say. */
    reference: text('reference'),
    billedOn: date('billed_on', { mode: 'string' }).notNull(),
    dueOn: date('due_on', { mode: 'string' }).notNull(),
    totalMinor: bigint('total_minor', { mode: 'bigint' }).notNull(),
    /** Quick win: the ITBIS within the total — ITBIS paid on purchases (adelantado), tax included in what is owed. */
    itbisMinor: bigint('itbis_minor', { mode: 'bigint' }).notNull().default(sql`0`),
    itbisRuleSetId: uuid('itbis_rule_set_id').references(() => ruleSets.id),
    state: text('state').$type<BillState>().notNull().default('open'),
    note: text('note'),
    entryId: uuid('entry_id')
      .notNull()
      .references(() => journalEntries.id),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    idempotencyKey: text('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('supplier_bills_itbis', sql`${t.itbisMinor} >= 0 and ${t.itbisMinor} < ${t.totalMinor} and (${t.itbisMinor} = 0 or ${t.itbisRuleSetId} is not null)`),
    uniqueIndex('supplier_bills_idempotency_key').on(t.spaceId, t.idempotencyKey),
    uniqueIndex('supplier_bills_reference_key').on(t.supplierId, t.reference).where(sql`${t.reference} is not null`),
    index('supplier_bills_space_due_idx').on(t.spaceId, t.dueOn),
    check('supplier_bills_total_positive', sql`${t.totalMinor} > 0`),
    check('supplier_bills_state_known', sql`${t.state} in ('open', 'part_paid', 'paid', 'cancelled')`),
    check('supplier_bills_due_after_billed', sql`${t.dueOn} >= ${t.billedOn}`),
  ],
);

/** US-044: what a bill was for — each line to an expense category. */
export const supplierBillLines = pgTable(
  'supplier_bill_lines',
  {
    billId: uuid('bill_id')
      .notNull()
      .references(() => supplierBills.id),
    lineNo: integer('line_no').notNull(),
    description: text('description').notNull(),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    itbisTreatment: text('itbis_treatment').$type<ItbisTreatment>(),
    itbisBp: integer('itbis_bp'),
    itbisMinor: bigint('itbis_minor', { mode: 'bigint' }).notNull().default(sql`0`),
    expenseAccountId: uuid('expense_account_id')
      .notNull()
      .references(() => accounts.id),
    /** US-047 / RCP-21: a line that is stock bought — capitalised to inventory, not expensed. */
    itemId: uuid('item_id').references(() => items.id),
    quantityMilli: bigint('quantity_milli', { mode: 'bigint' }),
  },
  (t) => [
    check('supplier_bill_lines_itbis', sql`(${t.itbisTreatment} is null or ${t.itbisTreatment} in ('general', 'reduced', 'exempt', 'zero')) and coalesce(${t.itbisTreatment} in ('general', 'reduced'), false) = (${t.itbisBp} is not null) and (${t.itbisBp} is not null or ${t.itbisMinor} = 0) and ${t.itbisMinor} >= 0`),
    primaryKey({ columns: [t.billId, t.lineNo] }),
    check('supplier_bill_lines_item_quantity', sql`(${t.itemId} is null) = (${t.quantityMilli} is null) and (${t.quantityMilli} is null or ${t.quantityMilli} > 0)`),
    check('supplier_bill_lines_amount_positive', sql`${t.amountMinor} > 0`),
    check('supplier_bill_lines_description_present', sql`length(btrim(${t.description})) > 0`),
  ],
);

/** US-044 / FR-089: paying a supplier bill, in part or in full — Dr payables · Cr money. */
export const billPayments = pgTable(
  'bill_payments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    billId: uuid('bill_id')
      .notNull()
      .references(() => supplierBills.id),
    paidOn: date('paid_on', { mode: 'string' }).notNull(),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    moneyAccountId: uuid('money_account_id')
      .notNull()
      .references(() => accounts.id),
    note: text('note'),
    entryId: uuid('entry_id')
      .notNull()
      .references(() => journalEntries.id),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    idempotencyKey: text('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('bill_payments_idempotency_key').on(t.spaceId, t.idempotencyKey),
    index('bill_payments_bill_idx').on(t.billId),
    check('bill_payments_amount_positive', sql`${t.amountMinor} > 0`),
  ],
);

export type Supplier = typeof suppliers.$inferSelect;
export type SupplierBill = typeof supplierBills.$inferSelect;

/** US-045 / FR-090: why an invoice was written off. */
export const WRITE_OFF_REASONS = ['customer_unreachable', 'customer_insolvent', 'disputed', 'too_small_to_pursue', 'other'] as const;
export type WriteOffReason = (typeof WRITE_OFF_REASONS)[number];

/**
 * US-045 / FR-090, AC-08.7: an invoice given up on. What it still owed goes to a bad-debt expense; the
 * invoice leaves the open list and stays in the history with its reason. Never changed or removed.
 */
export const saleWriteOffs = pgTable(
  'sale_write_offs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    saleId: uuid('sale_id')
      .notNull()
      .references(() => sales.id),
    writtenOffOn: date('written_off_on', { mode: 'string' }).notNull(),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    reason: text('reason').$type<WriteOffReason>().notNull(),
    note: text('note'),
    entryId: uuid('entry_id')
      .notNull()
      .references(() => journalEntries.id),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('sale_write_offs_sale_key').on(t.saleId),
    check('sale_write_offs_amount_positive', sql`${t.amountMinor} > 0`),
    check('sale_write_offs_reason_known', sql`${t.reason} in ('customer_unreachable', 'customer_insolvent', 'disputed', 'too_small_to_pursue', 'other')`),
    check('sale_write_offs_other_explained', sql`${t.reason} <> 'other' or length(btrim(coalesce(${t.note}, ''))) > 0`),
  ],
);

/** US-046 / FR-091, FR-092: the two control accounts checked after every business posting. */
export const CONTROLS = ['receivables', 'payables', 'inventory'] as const;
export type Control = (typeof CONTROLS)[number];

/**
 * US-046 / AC-08.6: a control account that stopped matching its open items. While one is open, the
 * business posts nothing; a re-check that finds the books matching again resolves it.
 */
export const controlIncidents = pgTable(
  'control_incidents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    control: text('control').$type<Control>().notNull(),
    /** What the control account held, and what its open items summed to, when it was caught. */
    ledgerMinor: bigint('ledger_minor', { mode: 'bigint' }).notNull(),
    openItemsMinor: bigint('open_items_minor', { mode: 'bigint' }).notNull(),
    detectedAt: timestamptz('detected_at').notNull().defaultNow(),
    resolvedAt: timestamptz('resolved_at'),
    resolvedByUserId: uuid('resolved_by_user_id').references(() => users.id),
  },
  (t) => [
    uniqueIndex('control_incidents_one_open').on(t.spaceId, t.control).where(sql`${t.resolvedAt} is null`),
    check('control_incidents_control_known', sql`${t.control} in ('receivables', 'payables', 'inventory')`),
  ],
);
export type ControlIncident = typeof controlIncidents.$inferSelect;

/** US-047 (and US-048 adjustments): every change of stock, quantity and value together (FR-096, FR-097). */
export const STOCK_MOVEMENT_KINDS = ['purchase', 'sale', 'adjustment', 'method_change', 'landed_cost'] as const;
export type StockMovementKind = (typeof STOCK_MOVEMENT_KINDS)[number];

/** US-048 / FR-097: why stock was adjusted. Only a count correction (or "other") can add stock. */
export const ADJUSTMENT_REASONS = ['damaged', 'expired', 'theft', 'lost', 'own_use', 'count_correction', 'other'] as const;
export type AdjustmentReason = (typeof ADJUSTMENT_REASONS)[number];

/**
 * US-047 / FR-096: stock in and out, each with its quantity and its value at cost. What is on hand,
 * and what it is worth, is the sum of these — never a figure kept apart (weighted average, FR-098).
 */
export const stockMovements = pgTable(
  'stock_movements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    itemId: uuid('item_id')
      .notNull()
      .references(() => items.id),
    kind: text('kind').$type<StockMovementKind>().notNull(),
    movedOn: date('moved_on', { mode: 'string' }).notNull(),
    /** Thousandths of a unit; positive in, negative out. */
    quantityMilli: bigint('quantity_milli', { mode: 'bigint' }).notNull(),
    /** At cost; the same sign as the quantity. */
    valueMinor: bigint('value_minor', { mode: 'bigint' }).notNull(),
    saleId: uuid('sale_id').references(() => sales.id),
    billId: uuid('bill_id').references(() => supplierBills.id),
    /** A cash purchase is its own operation, so it carries its own key. */
    idempotencyKey: text('idempotency_key'),
    requestHash: text('request_hash'),
    /** US-048: an adjustment always says why; nothing else carries one. */
    reason: text('reason').$type<AdjustmentReason>(),
    note: text('note'),
    /** US-122: the method version whose adoption moved this value. */
    valuationMethodId: uuid('valuation_method_id').references((): AnyPgColumn => valuationMethods.id),
    /** US-123: the landed cost this value came from, and the purchase whose goods it was spread onto. */
    landedCostId: uuid('landed_cost_id').references((): AnyPgColumn => landedCosts.id),
    /** FR-285: where the quantity moved. Value-only movements have none — they belong to the item, not a place. */
    locationId: uuid('location_id').references((): AnyPgColumn => stockLocations.id),
    appliesToMovementId: uuid('applies_to_movement_id').references((): AnyPgColumn => stockMovements.id),
    entryId: uuid('entry_id')
      .notNull()
      .references(() => journalEntries.id),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('stock_movements_item_idx').on(t.itemId, t.movedOn),
    uniqueIndex('stock_movements_idempotency_key').on(t.spaceId, t.idempotencyKey).where(sql`${t.idempotencyKey} is not null`),
    check('stock_movements_kind_known', sql`${t.kind} in ('purchase', 'sale', 'adjustment', 'method_change', 'landed_cost')`),
    // US-122 / FR-283, US-123 / FR-284: a method change and a landed cost move value, never quantity — the only movements that may.
    check('stock_movements_quantity_nonzero', sql`${t.quantityMilli} <> 0 or ${t.kind} in ('method_change', 'landed_cost')`),
    // FR-285: every movement of quantity happens somewhere (filled with the default location by trigger 0079).
    check('stock_movements_location', sql`(${t.quantityMilli} = 0) = (${t.locationId} is null)`),
    check(
      'stock_movements_landed_cost',
      sql`${t.kind} <> 'landed_cost' or (${t.quantityMilli} = 0 and ${t.valueMinor} > 0 and ${t.landedCostId} is not null and ${t.appliesToMovementId} is not null)`,
    ),
    check('stock_movements_method_change', sql`${t.kind} <> 'method_change' or (${t.quantityMilli} = 0 and ${t.valueMinor} <> 0 and ${t.valuationMethodId} is not null)`),
    check('stock_movements_purchase_in', sql`${t.kind} <> 'purchase' or (${t.quantityMilli} > 0 and ${t.valueMinor} > 0)`),
    check('stock_movements_sale_out', sql`${t.kind} <> 'sale' or (${t.quantityMilli} < 0 and ${t.valueMinor} <= 0 and ${t.saleId} is not null)`),
    check('stock_movements_reason_known', sql`${t.reason} is null or ${t.reason} in ('damaged', 'expired', 'theft', 'lost', 'own_use', 'count_correction', 'other')`),
    check('stock_movements_adjustment_reason', sql`(${t.kind} = 'adjustment') = (${t.reason} is not null)`),
    check('stock_movements_adjustment_value', sql`${t.kind} <> 'adjustment' or (${t.quantityMilli} > 0 and ${t.valueMinor} > 0) or (${t.quantityMilli} < 0 and ${t.valueMinor} < 0)`),
  ],
);
export type StockMovement = typeof stockMovements.$inferSelect;

/**
 * US-049 / FR-099: a petty-cash fund — a cash account of the business with a float it is kept at.
 * Small expenses are paid from it and recorded in the same books; a top-up brings it back to the float,
 * and a physical count (US-015) reconciles it.
 */
export const pettyCashFunds = pgTable(
  'petty_cash_funds',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id),
    /** The amount the fund is kept at; a top-up restores it. */
    floatMinor: bigint('float_minor', { mode: 'bigint' }).notNull(),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    idempotencyKey: text('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('petty_cash_funds_account_key').on(t.accountId),
    uniqueIndex('petty_cash_funds_idempotency_key').on(t.spaceId, t.idempotencyKey),
    check('petty_cash_funds_float_positive', sql`${t.floatMinor} > 0`),
  ],
);
export type PettyCashFund = typeof pettyCashFunds.$inferSelect;

export const PETTY_CASH_MOVEMENT_KINDS = ['float', 'disbursement', 'top_up'] as const;
export type PettyCashMovementKind = (typeof PETTY_CASH_MOVEMENT_KINDS)[number];

/** US-049: the float paid in, each small expense paid out, each top-up — every one with its entry. */
export const pettyCashMovements = pgTable(
  'petty_cash_movements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    fundId: uuid('fund_id')
      .notNull()
      .references(() => pettyCashFunds.id),
    kind: text('kind').$type<PettyCashMovementKind>().notNull(),
    movedOn: date('moved_on', { mode: 'string' }).notNull(),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    /** Where the money came from (float, top-up) or what it was spent on (disbursement). */
    counterAccountId: uuid('counter_account_id')
      .notNull()
      .references(() => accounts.id),
    description: text('description'),
    idempotencyKey: text('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    entryId: uuid('entry_id')
      .notNull()
      .references(() => journalEntries.id),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('petty_cash_movements_fund_idx').on(t.fundId, t.movedOn),
    uniqueIndex('petty_cash_movements_idempotency_key').on(t.spaceId, t.idempotencyKey),
    check('petty_cash_movements_kind_known', sql`${t.kind} in ('float', 'disbursement', 'top_up')`),
    check('petty_cash_movements_amount_positive', sql`${t.amountMinor} > 0`),
    check('petty_cash_movements_disbursement_described', sql`${t.kind} <> 'disbursement' or length(btrim(coalesce(${t.description}, ''))) > 0`),
  ],
);
export type PettyCashMovement = typeof pettyCashMovements.$inferSelect;

/**
 * US-050 / FR-100, FR-104: one upload of a bank statement. It posts nothing; it records what was read,
 * and names every row it could not read so the owner can enter it by hand.
 */
export const statementImports = pgTable(
  'statement_imports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id),
    fileName: text('file_name'),
    fileHash: text('file_hash').notNull(),
    readableCount: integer('readable_count').notNull(),
    newCount: integer('new_count').notNull(),
    alreadyRecordedCount: integer('already_recorded_count').notNull(),
    /** FR-104: each row that could not be read, by line, with why and what it said. */
    unreadable: jsonb('unreadable').$type<{ line: number; reason: string; raw: string }[]>().notNull(),
    periodStart: date('period_start', { mode: 'string' }),
    periodEnd: date('period_end', { mode: 'string' }),
    /** The bank's own closing balance, when the file prints a running balance. */
    closingBalanceMinor: bigint('closing_balance_minor', { mode: 'bigint' }),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [index('statement_imports_account_idx').on(t.accountId, t.createdAt)],
);
export type StatementImport = typeof statementImports.$inferSelect;

export const STATEMENT_LINE_STATES = ['unmatched', 'matched', 'recorded'] as const;
export type StatementLineState = (typeof STATEMENT_LINE_STATES)[number];

/**
 * US-050 / FR-100, FR-101: a movement the bank says happened. Unmatched until the owner confirms it —
 * matched to an entry already in the books, or recorded as a new one. The row key makes a re-import a
 * no-op that reports the row as already recorded.
 */
export const statementLines = pgTable(
  'statement_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id),
    /** The import that first brought it; null when entered by hand for an unreadable row. */
    importId: uuid('import_id').references(() => statementImports.id),
    rowKey: text('row_key').notNull(),
    lineNo: integer('line_no'),
    postedOn: date('posted_on', { mode: 'string' }).notNull(),
    description: text('description').notNull(),
    reference: text('reference'),
    /** Signed, as the account sees it: money in is positive. */
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    state: text('state').$type<StatementLineState>().notNull().default('unmatched'),
    /** The entry it was matched to, or the one recorded for it. */
    entryId: uuid('entry_id').references(() => journalEntries.id),
    confirmedByUserId: uuid('confirmed_by_user_id').references(() => users.id),
    confirmedAt: timestamptz('confirmed_at'),
    /**
     * E24 / US-109: brought by a bank connection — the provider transaction it is, and which part of it: the
     * movement, or the fee the provider netted from it (FR-250), each its own line.
     */
    factId: uuid('fact_id').references((): AnyPgColumn => connectionFacts.id),
    providerPart: text('provider_part').$type<'movement' | 'fee'>(),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('statement_lines_row_key').on(t.accountId, t.rowKey),
    // FR-245, AC-24.3: one proposal per provider transaction (and one for its fee), however often it is read.
    uniqueIndex('statement_lines_one_per_fact').on(t.factId, t.providerPart).where(sql`${t.factId} is not null`),
    check('statement_lines_provider_part', sql`(${t.factId} is null) = (${t.providerPart} is null) and (${t.providerPart} is null or ${t.providerPart} in ('movement', 'fee'))`),
    // One bank movement per entry: an entry is never matched twice.
    uniqueIndex('statement_lines_one_per_entry').on(t.entryId).where(sql`${t.entryId} is not null`),
    index('statement_lines_account_idx').on(t.accountId, t.postedOn),
    check('statement_lines_state_known', sql`${t.state} in ('unmatched', 'matched', 'recorded')`),
    check('statement_lines_amount_nonzero', sql`${t.amountMinor} <> 0`),
    check('statement_lines_entry_iff_confirmed', sql`(${t.state} = 'unmatched') = (${t.entryId} is null)`),
  ],
);
export type StatementLine = typeof statementLines.$inferSelect;

/**
 * E24 / US-110, FR-248: "this entry is not that counterparty's" — remembered on the account, so the same wrong
 * proposal is not made again for a movement from the same counterparty. Made when the owner rejects a
 * proposal, or undoes a match that proved wrong (FR-251). Kept as it was said.
 */
export const statementMatchRejections = pgTable(
  'statement_match_rejections',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id),
    /** The movement's counterparty as UFE reads it from the description: letters only, in capitals. */
    counterparty: text('counterparty').notNull(),
    entryId: uuid('entry_id')
      .notNull()
      .references(() => journalEntries.id),
    /** The line it was said about, and how: a proposal turned down, or a match undone. */
    lineId: uuid('line_id')
      .notNull()
      .references(() => statementLines.id),
    kind: text('kind').$type<'rejected' | 'undone'>().notNull(),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamptz('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('statement_match_rejections_once').on(t.accountId, t.counterparty, t.entryId),
    check('statement_match_rejections_kind', sql`${t.kind} in ('rejected', 'undone')`),
    check('statement_match_rejections_counterparty', sql`length(${t.counterparty}) between 1 and 200`),
  ],
);

export const RECONCILIATION_STATES = ['balanced', 'unresolved', 'carried'] as const;
export type ReconciliationState = (typeof RECONCILIATION_STATES)[number];
export const VARIANCE_REASONS = ['in_transit', 'bank_error', 'under_review', 'other'] as const;
export type VarianceReason = (typeof VARIANCE_REASONS)[number];

/**
 * US-050 / FR-102 (FR-036): the bank's closing balance against the books' for a period. A variance is
 * either resolved — the books brought to agree, then rechecked — or carried with a reason; until then
 * it is unresolved, which blocks the business close (FR-103, E10).
 */
export const reconciliations = pgTable(
  'reconciliations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id),
    periodStart: date('period_start', { mode: 'string' }).notNull(),
    periodEnd: date('period_end', { mode: 'string' }).notNull(),
    statementClosingMinor: bigint('statement_closing_minor', { mode: 'bigint' }).notNull(),
    computedMinor: bigint('computed_minor', { mode: 'bigint' }).notNull(),
    varianceMinor: bigint('variance_minor', { mode: 'bigint' }).notNull(),
    state: text('state').$type<ReconciliationState>().notNull(),
    varianceReason: text('variance_reason').$type<VarianceReason>(),
    note: text('note'),
    checkedAt: timestamptz('checked_at').notNull(),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    idempotencyKey: text('idempotency_key').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('reconciliations_idempotency_key').on(t.spaceId, t.idempotencyKey),
    uniqueIndex('reconciliations_period_key').on(t.accountId, t.periodEnd),
    check('reconciliations_period_order', sql`${t.periodStart} <= ${t.periodEnd}`),
    check('reconciliations_variance_is_difference', sql`${t.varianceMinor} = ${t.statementClosingMinor} - ${t.computedMinor}`),
    check('reconciliations_state_known', sql`${t.state} in ('balanced', 'unresolved', 'carried')`),
    check(
      'reconciliations_state_matches_variance',
      sql`(${t.state} = 'balanced') = (${t.varianceMinor} = 0) and (${t.state} = 'carried') = (${t.varianceReason} is not null)`,
    ),
    check('reconciliations_reason_known', sql`${t.varianceReason} is null or ${t.varianceReason} in ('in_transit', 'bank_error', 'under_review', 'other')`),
  ],
);
export type Reconciliation = typeof reconciliations.$inferSelect;

/**
 * US-054 / FR-108, FR-109: a closed month. Its statements are a snapshot — canonical JSON with its
 * hash, never rewritten — and every day through its end is locked: no entry may post into it. A
 * reopen (US-055) marks the close reopened and keeps the snapshot exactly as it was.
 */
export const periodCloses = pgTable(
  'period_closes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    /** YYYY-MM. */
    month: text('month').notNull(),
    periodStart: date('period_start', { mode: 'string' }).notNull(),
    periodEnd: date('period_end', { mode: 'string' }).notNull(),
    statements: text('statements').notNull(),
    statementsHash: text('statements_hash').notNull(),
    closedByUserId: uuid('closed_by_user_id')
      .notNull()
      .references(() => users.id),
    closedAt: timestamptz('closed_at').notNull(),
    reopenedAt: timestamptz('reopened_at'),
    reopenedByUserId: uuid('reopened_by_user_id').references(() => users.id),
    reopenReason: text('reopen_reason'),
    idempotencyKey: text('idempotency_key').notNull(),
  },
  (t) => [
    uniqueIndex('period_closes_idempotency_key').on(t.spaceId, t.idempotencyKey),
    // A month is closed once at a time; a reopened close stays as history.
    uniqueIndex('period_closes_one_open').on(t.spaceId, t.month).where(sql`${t.reopenedAt} is null`),
    check('period_closes_month_format', sql`${t.month} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    check('period_closes_period_order', sql`${t.periodStart} <= ${t.periodEnd}`),
    check('period_closes_reopen_reasoned', sql`(${t.reopenedAt} is null) = (${t.reopenReason} is null)`),
  ],
);
export type PeriodClose = typeof periodCloses.$inferSelect;

export const ONBOARDING_PATHS = ['personal', 'household', 'business'] as const;
export type OnboardingPath = (typeof ONBOARDING_PATHS)[number];
/** US-059: the steps after choosing a path, in order; `done` is the available-money figure, explained. */
export const ONBOARDING_STEPS = ['money', 'income', 'commitments', 'done'] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

/**
 * US-059 / FR-119, FR-120: where a person is in onboarding — one row each, kept on the server so
 * leaving at any step and coming back continues from that step, on any device.
 */
export const onboardingProgress = pgTable(
  'onboarding_progress',
  {
    userId: uuid('user_id')
      .primaryKey()
      .references(() => users.id),
    path: text('path').$type<OnboardingPath>().notNull(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    step: text('step').$type<OnboardingStep>().notNull(),
    startedAt: timestamptz('started_at').notNull(),
    updatedAt: timestamptz('updated_at').notNull(),
    completedAt: timestamptz('completed_at'),
    /** Left without finishing, by choice: not offered again unless asked for. */
    dismissedAt: timestamptz('dismissed_at'),
  },
  (t) => [
    check('onboarding_path_known', sql`${t.path} in ('personal', 'household', 'business')`),
    check('onboarding_step_known', sql`${t.step} in ('money', 'income', 'commitments', 'done')`),
    check('onboarding_done_when_completed', sql`(${t.completedAt} is null) or ${t.step} = 'done'`),
  ],
);
export type OnboardingProgress = typeof onboardingProgress.$inferSelect;

export const IMPORT_SOURCES = ['notebook', 'spreadsheet', 'statement'] as const;
export type ImportSource = (typeof IMPORT_SOURCES)[number];

/**
 * US-060 / FR-121, FR-123: one import, committed. It records where the rows came from, which template
 * read them and how sure that reading was, so a mis-read can be traced back to its batch and row.
 */
export const importBatches = pgTable(
  'import_batches',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    source: text('source').$type<ImportSource>().notNull(),
    templateVersion: text('template_version').notNull(),
    /** FR-268: how sure the reading was — see PARSE_CONFIDENCES. `typed`: a person entered each field, nothing was guessed. */
    parseConfidence: text('parse_confidence').$type<ParseConfidence>().notNull(),
    moneyAccountId: uuid('money_account_id').references(() => accounts.id),
    /** US-061 / FR-128: a large file is written in chunks; `running` until every confirmed row is done. */
    status: text('status').$type<'running' | 'completed'>().notNull().default('completed'),
    fileName: text('file_name'),
    fileHash: text('file_hash'),
    /** Which column held what, as confirmed by the person. */
    mapping: jsonb('mapping').$type<Record<string, number>>(),
    /** FR-129: each line that could not be read, named. */
    unreadable: jsonb('unreadable').$type<{ line: number; reason: string; raw: string }[]>().notNull().default(sql`'[]'::jsonb`),
    rowCount: integer('row_count').notNull(),
    /** AC-11.6: the rows the person confirmed for writing — the written count must come to this. */
    confirmedCount: integer('confirmed_count').notNull().default(0),
    writtenCount: integer('written_count').notNull(),
    alreadyRecordedCount: integer('already_recorded_count').notNull(),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    idempotencyKey: text('idempotency_key').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('import_batches_idempotency_key').on(t.spaceId, t.idempotencyKey),
    check('import_batches_source_known', sql`${t.source} in ('notebook', 'spreadsheet', 'statement')`),
    check('import_batches_confidence_known', sql`${t.parseConfidence} in ('typed', 'mapped', 'template_full', 'template_partial')`),
    // US-117 / FR-265, FR-268: a statement is read by a registered template, and only a template's reading is a template's confidence.
    check('import_batches_template_confidence', sql`(${t.source} = 'statement') = (${t.parseConfidence} in ('template_full', 'template_partial'))`),
    check('import_batches_status_known', sql`${t.status} in ('running', 'completed')`),
    check('import_batches_counts', sql`${t.writtenCount} + ${t.alreadyRecordedCount} <= ${t.rowCount}`),
    check('import_batches_completed_counts', sql`${t.status} <> 'completed' or ${t.writtenCount} + ${t.alreadyRecordedCount} = ${t.rowCount}`),
  ],
);
export type ImportBatch = typeof importBatches.$inferSelect;

/** Each row of a committed import and what became of it: the entry it wrote, or the one it already was. */
export const importRows = pgTable(
  'import_rows',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    batchId: uuid('batch_id')
      .notNull()
      .references(() => importBatches.id),
    rowNo: integer('row_no').notNull(),
    rowKey: text('row_key').notNull(),
    /** `pending` while a large import is still being written (US-061). */
    outcome: text('outcome').$type<'pending' | 'written' | 'already_recorded'>().notNull(),
    /** The row as read, kept until it is written: what makes a stopped import resumable. */
    data: jsonb('data').$type<{ date: string; description: string; amountMinor: string; direction: 'in' | 'out' }>(),
    entryId: uuid('entry_id').references(() => journalEntries.id),
  },
  (t) => [
    uniqueIndex('import_rows_batch_row').on(t.batchId, t.rowNo),
    index('import_rows_pending').on(t.batchId, t.rowNo).where(sql`${t.outcome} = 'pending'`),
    check('import_rows_outcome_known', sql`${t.outcome} in ('pending', 'written', 'already_recorded')`),
    check('import_rows_entry_when_done', sql`(${t.outcome} = 'pending') = (${t.entryId} is null)`),
  ],
);

export const ATTACHMENT_TARGETS = ['entry', 'obligation', 'asset'] as const;
export type AttachmentTarget = (typeof ATTACHMENT_TARGETS)[number];

/**
 * US-062 / FR-125: evidence attached to what it proves — an entry for now; obligations and assets
 * follow (US-064). An attachment is a slot that keeps every version of its document (FR-124).
 */
export const attachments = pgTable(
  'attachments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    targetKind: text('target_kind').$type<AttachmentTarget>().notNull(),
    /** The entry it proves; its visibility decides who may see the attachment (US-033). */
    entryId: uuid('entry_id').references(() => journalEntries.id),
    /** US-064 / FR-125: or the obligation (a contract, a policy) or the asset (a title, a warranty). */
    obligationId: uuid('obligation_id').references(() => obligations.id),
    assetId: uuid('asset_id').references(() => assets.id),
    label: text('label'),
    /** FR-126: when the document stops being valid — a licence, an insurance policy, a warranty. */
    expiresOn: date('expires_on', { mode: 'string' }),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('attachments_entry_idx').on(t.entryId),
    index('attachments_obligation_idx').on(t.obligationId),
    index('attachments_asset_idx').on(t.assetId),
    index('attachments_expiry_idx').on(t.spaceId, t.expiresOn).where(sql`${t.expiresOn} is not null`),
    check('attachments_target_known', sql`${t.targetKind} in ('entry', 'obligation', 'asset')`),
    // Exactly the one link its kind names.
    check(
      'attachments_entry_target',
      sql`(${t.targetKind} = 'entry') = (${t.entryId} is not null) and (${t.targetKind} = 'obligation') = (${t.obligationId} is not null) and (${t.targetKind} = 'asset') = (${t.assetId} is not null)`,
    ),
  ],
);
export type Attachment = typeof attachments.$inferSelect;

/** AC-11.4: each version of an attachment's document; the highest is current, every earlier one stays. */
export const attachmentVersions = pgTable(
  'attachment_versions',
  {
    attachmentId: uuid('attachment_id')
      .notNull()
      .references(() => attachments.id),
    version: integer('version').notNull(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.attachmentId, t.version] }), check('attachment_versions_positive', sql`${t.version} >= 1`)],
);
export type AttachmentVersion = typeof attachmentVersions.$inferSelect;

/**
 * US-067 / FR-135, FR-136: the audit trail. Written only by the database's own triggers — on every
 * table holding a space's records — and read only by the space's owner; never changed, never removed
 * (AC-12.5). Before and after are SHA-256 references to the record, not copies of it. No foreign keys:
 * the trail outlives what it describes.
 */
export const auditEvents = pgTable(
  'audit_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    seq: bigint('seq', { mode: 'number' }).generatedAlwaysAsIdentity(),
    spaceId: uuid('space_id'),
    actorUserId: uuid('actor_user_id'),
    requestId: text('request_id'),
    action: text('action').notNull(),
    objectTable: text('object_table').notNull(),
    objectId: uuid('object_id'),
    beforeHash: text('before_hash'),
    afterHash: text('after_hash'),
    changed: text('changed').array(),
    at: timestamptz('at').notNull().defaultNow(),
  },
  (t) => [
    index('audit_events_space_idx').on(t.spaceId, t.seq),
    index('audit_events_object_idx').on(t.objectId),
    check('audit_events_action_known', sql`${t.action} in ('insert', 'update', 'delete')`),
  ],
);

/**
 * US-068 / FR-137, FR-138: the export was offered before a deletion — shown to this person, for this
 * space or (space null) for the whole account. A deletion is accepted only with a recent offer.
 */
export const deletionOffers = pgTable(
  'deletion_offers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    /** Null for the whole account. No foreign key: the space this offer was for may be gone. */
    targetSpaceId: uuid('target_space_id'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [index('deletion_offers_user_idx').on(t.userId, t.createdAt)],
);

export const ACCOUNT_DELETION_STATUSES = ['scheduled', 'cancelled', 'blocked', 'completed'] as const;
export type AccountDeletionStatus = (typeof ACCOUNT_DELETION_STATUSES)[number];

/**
 * US-068 / FR-137, AC-12.4: an account deletion, in two steps — asked for with the password, then
 * carried out once the delay has passed, unless cancelled. Kept after completion as the record that it
 * happened (the retention note says so); `spaces` names what was removed.
 */
export const accountDeletions = pgTable(
  'account_deletions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    status: text('status').$type<AccountDeletionStatus>().notNull().default('scheduled'),
    requestedAt: timestamptz('requested_at').notNull(),
    scheduledFor: timestamptz('scheduled_for').notNull(),
    cancelledAt: timestamptz('cancelled_at'),
    completedAt: timestamptz('completed_at'),
    blockedReason: text('blocked_reason'),
    spaces: jsonb('spaces').$type<{ id: string; kind: string }[]>(),
  },
  (t) => [
    index('account_deletions_due_idx').on(t.status, t.scheduledFor),
    uniqueIndex('account_deletions_one_open').on(t.userId).where(sql`${t.status} in ('scheduled', 'blocked')`),
    check('account_deletions_status_known', sql`${t.status} in ('scheduled', 'cancelled', 'blocked', 'completed')`),
  ],
);

/**
 * E14 / FR-149, FR-150, DEC-17: the plan catalogue for a market, versioned — a price change is a new
 * version, never an edit, so what someone agreed to stays known. Version 1 holds placeholder prices.
 */
export const planCatalogues = pgTable(
  'plan_catalogues',
  {
    version: integer('version').primaryKey(),
    market: text('market').notNull(),
    currency: text('currency').notNull(),
    /** DEC-17: prices not yet validated by a real cohort; shown as such. */
    placeholder: boolean('placeholder').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [index('plan_catalogues_market_idx').on(t.market, t.version)],
);

export const planPrices = pgTable(
  'plan_prices',
  {
    version: integer('version')
      .notNull()
      .references(() => planCatalogues.version),
    plan: text('plan').notNull(),
    cadence: text('cadence').notNull(),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.version, t.plan, t.cadence] }),
    check('plan_prices_plan_known', sql`${t.plan} in ('personal', 'hogar', 'negocio')`),
    check('plan_prices_cadence_known', sql`${t.cadence} in ('quincenal', 'mensual', 'trimestral', 'semestral', 'anual')`),
    check('plan_prices_positive', sql`${t.amountMinor} > 0`),
  ],
);

/**
 * E14 / FR-153, FR-156: the plan a space is on. A space starts with a 14-day trial of its kind's
 * paid plan, without a card; when it ends, the space is on Gratis with everything in it intact.
 * Whether it is still in trial is worked out from the dates, never stored as a state that can go stale.
 */
export const spacePlans = pgTable('space_plans', {
  spaceId: uuid('space_id')
    .primaryKey()
    .references(() => spaces.id),
  /** The paid plan this space would be on: its kind's. */
  plan: text('plan').notNull(),
  trialStartedAt: timestamptz('trial_started_at'),
  trialEndsAt: timestamptz('trial_ends_at'),
  /** FR-156: the one reminder, sent at day 11. */
  trialRemindedAt: timestamptz('trial_reminded_at'),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
});

/**
 * US-075 / FR-152: what was shown before a purchase — the price for one plan, cadence and method from
 * one catalogue version, with every disclosure. A checkout can only confirm an offer, so what is
 * agreed is exactly what was shown.
 */
export const checkoutOffers = pgTable(
  'checkout_offers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    catalogueVersion: integer('catalogue_version')
      .notNull()
      .references(() => planCatalogues.version),
    plan: text('plan').notNull(),
    cadence: text('cadence').notNull(),
    method: text('method').notNull(),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    currency: text('currency').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    expiresAt: timestamptz('expires_at').notNull(),
  },
  (t) => [index('checkout_offers_space_idx').on(t.spaceId, t.createdAt)],
);

export const SUBSCRIPTION_STATUSES = ['awaiting_payment', 'active', 'past_due', 'cancelled', 'ended'] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

/**
 * E14: a space's subscription. US-075 creates it from an accepted offer, with the person's explicit
 * consent to each disclosure stored beside the pricing version, cadence and method (the mandate).
 * Until a payment provider is connected it stays awaiting payment: nothing is charged.
 */
export const subscriptions = pgTable(
  'subscriptions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    offerId: uuid('offer_id')
      .notNull()
      .references(() => checkoutOffers.id),
    plan: text('plan').notNull(),
    cadence: text('cadence').notNull(),
    method: text('method').notNull(),
    catalogueVersion: integer('catalogue_version').notNull(),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    currency: text('currency').notNull(),
    status: text('status').$type<SubscriptionStatus>().notNull(),
    /** US-076: a fortnight's charge days — the 15th and month end ('payday'), or the 1st and 16th ('start'). */
    anchor: text('anchor'),
    /** The first day paid for; charges follow the schedule from here. */
    startsOn: date('starts_on'),
    /** The card, as the provider's reusable reference — never a card number. */
    mandate: jsonb('mandate').$type<{ provider: string; ref: string; brand: string; last4: string }>(),
    /** Access is paid up to (not including) this day. */
    paidThrough: date('paid_through'),
    /** US-077 / FR-158: cancelled by its owner — no charge from this day on; the plan lasts until it. */
    cancelAt: date('cancel_at'),
    cancelledAt: timestamptz('cancelled_at'),
    /** Which disclosures were acknowledged, when, by whom, in which request. */
    consent: jsonb('consent').$type<{ acknowledged: string[]; at: string; userId: string; requestId: string | null }>().notNull(),
    createdAt: timestamptz('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('subscriptions_one_open').on(t.spaceId).where(sql`${t.status} in ('awaiting_payment', 'active', 'past_due')`),
    check('subscriptions_status_known', sql`${t.status} in ('awaiting_payment', 'active', 'past_due', 'cancelled', 'ended')`),
    check('subscriptions_method_known', sql`${t.method} in ('card', 'transfer')`),
    check('subscriptions_biweekly_card_only', sql`${t.cadence} <> 'quincenal' or ${t.method} = 'card'`),
    check('subscriptions_anchor_known', sql`${t.anchor} is null or ${t.anchor} in ('payday', 'start')`),
  ],
);

/**
 * US-076: one charge per period, ever — the idempotency key is the subscription and the period's first
 * day, unique here and sent to the provider, so a run repeated or retried charges nothing twice.
 */
export const charges = pgTable(
  'charges',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    subscriptionId: uuid('subscription_id')
      .notNull()
      .references(() => subscriptions.id),
    periodStart: date('period_start').notNull(),
    periodEnd: date('period_end').notNull(),
    dueOn: date('due_on').notNull(),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    currency: text('currency').notNull(),
    prorated: boolean('prorated').notNull(),
    status: text('status').$type<'pending' | 'succeeded' | 'failed'>().notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    provider: text('provider').notNull(),
    providerRef: text('provider_ref'),
    failureReason: text('failure_reason'),
    createdAt: timestamptz('created_at').notNull(),
    settledAt: timestamptz('settled_at'),
  },
  (t) => [
    uniqueIndex('charges_one_per_period').on(t.subscriptionId, t.periodStart),
    uniqueIndex('charges_idempotency_key').on(t.idempotencyKey),
    check('charges_status_known', sql`${t.status} in ('pending', 'succeeded', 'failed')`),
    check('charges_positive', sql`${t.amountMinor} > 0`),
  ],
);

export const COMMERCIAL_EVENTS = ['price_page_view', 'paywall_hit', 'offer_view', 'checkout', 'conversion'] as const;
export type CommercialEventKind = (typeof COMMERCIAL_EVENTS)[number];

/**
 * US-080 / FR-159: the moments that decide a price — the price page seen, a paywall met, a cadence
 * chosen, a checkout, a first payment. One row per moment, per person; no amounts, no records of
 * theirs. Deleted with the person's account.
 */
export const commercialEvents = pgTable(
  'commercial_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    kind: text('kind').$type<CommercialEventKind>().notNull(),
    spaceKind: text('space_kind'),
    capability: text('capability'),
    cadence: text('cadence'),
    method: text('method'),
    catalogueVersion: integer('catalogue_version'),
    at: timestamptz('at').notNull(),
  },
  (t) => [
    index('commercial_events_kind_idx').on(t.kind, t.at),
    index('commercial_events_user_idx').on(t.userId),
    check('commercial_events_kind_known', sql`${t.kind} in ('price_page_view', 'paywall_hit', 'offer_view', 'checkout', 'conversion')`),
  ],
);

/** US-080 / FR-160: a promotion that ran — any cohort measured across it is void and must be re-run. */
export const promotions = pgTable('promotions', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  startsOn: date('starts_on').notNull(),
  endsOn: date('ends_on').notNull(),
  createdAt: timestamptz('created_at').notNull(),
});

export const GUIDANCE_CATEGORIES = ['registration', 'invoicing', 'contributions', 'complaints', 'common_errors', 'credit'] as const;
export type GuidanceCategory = (typeof GUIDANCE_CATEGORIES)[number];
export const GUIDANCE_AUDIENCES = ['individual', 'household', 'informal_business', 'formal_business'] as const;
export type GuidanceAudience = (typeof GUIDANCE_AUDIENCES)[number];

/**
 * US-081 / FR-165–FR-167: a plain-language explanation of a Dominican process — what it is, which
 * institution, which documents, which steps, for whom, and what it does not cover. Each version is
 * its own row: a published version is never edited, a correction is a new version. It reaches anyone
 * only once published, and publishing needs a source and a named reviewer.
 */
export const guidanceArticles = pgTable(
  'guidance_articles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    slug: text('slug').notNull(),
    version: integer('version').notNull(),
    category: text('category').$type<GuidanceCategory>().notNull(),
    audiences: text('audiences').array().$type<GuidanceAudience[]>().notNull(),
    locale: text('locale').notNull().default('es'),
    title: text('title').notNull(),
    summary: text('summary').notNull(),
    institution: jsonb('institution').$type<{ name: string; url: string | null }>().notNull(),
    documents: jsonb('documents').$type<string[]>().notNull(),
    steps: jsonb('steps').$type<string[]>().notNull(),
    limitations: text('limitations').notNull(),
    sources: jsonb('sources').$type<{ title: string; url: string }[]>().notNull(),
    status: text('status').$type<'draft' | 'published' | 'withdrawn'>().notNull().default('draft'),
    reviewerName: text('reviewer_name'),
    reviewerRole: text('reviewer_role'),
    /** FR-166: when a reviewer last checked it against its sources. */
    verifiedOn: date('verified_on'),
    /** AC-15.2: past this day it is stale — shown degraded, and nothing may calculate from it. */
    reviewDue: date('review_due'),
    publishedAt: timestamptz('published_at'),
    createdAt: timestamptz('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('guidance_articles_slug_version').on(t.slug, t.version),
    check('guidance_articles_category_known', sql`${t.category} in ('registration', 'invoicing', 'contributions', 'complaints', 'common_errors', 'credit')`),
    check('guidance_articles_status_known', sql`${t.status} in ('draft', 'published', 'withdrawn')`),
    // FR-167, in the database too: nothing is published without a source and a named reviewer.
    check(
      'guidance_articles_publishable',
      sql`${t.status} = 'draft' or (jsonb_array_length(${t.sources}) > 0 and ${t.reviewerName} is not null and btrim(${t.reviewerName}) <> '' and ${t.verifiedOn} is not null and ${t.reviewDue} is not null)`,
    ),
  ],
);

export { NOTIFICATION_KINDS } from '@ufe/shared';
export type { NotificationKind };

/**
 * US-083 / FR-170, FR-172: one notification centre across a person's spaces. Each notification comes
 * from an event, says what changed and what it asks (its kind and details), and leads to its object.
 * One per event per person — the pair is unique, so a retried delivery adds nothing (AC-15.5).
 */
export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    /** The space the object lives in; null for what is about the person alone. No foreign key: a deleted space leaves its notices behind until they are read. */
    subjectSpaceId: uuid('subject_space_id'),
    eventKey: text('event_key').notNull(),
    kind: text('kind').$type<NotificationKind>().notNull(),
    /** Where it leads: the object itself (AC-15.4). */
    href: text('href').notNull(),
    details: jsonb('details').$type<Record<string, string>>().notNull(),
    createdAt: timestamptz('created_at').notNull(),
    readAt: timestamptz('read_at'),
    /** US-084: delivered right away, or held quietly for the weekly digest (never counted as unread on its own). */
    delivery: text('delivery').$type<'instant' | 'digest'>().notNull().default('instant'),
    /** The digest notification that carried it, once sent. */
    digestId: uuid('digest_id'),
  },
  (t) => [
    uniqueIndex('notifications_once').on(t.userId, t.eventKey),
    index('notifications_user_idx').on(t.userId, t.createdAt),
    check('notifications_kind_known', sql`${t.kind} in ('obligation_due', 'promise_due', 'document_expiring', 'trial_ending', 'charge_failed', 'member_joined', 'policy_renewing', 'review_raised', 'rule_defect', 'rule_corrected', 'digest')`),
    check('notifications_delivery_known', sql`${t.delivery} in ('instant', 'digest')`),
  ],
);

/**
 * US-084 / FR-171: per person, per space, per category — right away, in the weekly digest, or off. No row
 * means right away. Keyed on subject_space_id (no foreign key, like notifications): it is the person's
 * own choice, never part of a space's export.
 */
export const notificationPreferences = pgTable(
  'notification_preferences',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    subjectSpaceId: uuid('subject_space_id').notNull(),
    category: text('category').$type<NotificationCategory>().notNull(),
    mode: text('mode').$type<DeliveryMode>().notNull(),
    updatedAt: timestamptz('updated_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.subjectSpaceId, t.category] }),
    check('notification_preferences_category_known', sql`${t.category} in ('due', 'documents', 'plan', 'members', 'rules')`),
    check('notification_preferences_mode_known', sql`${t.mode} in ('instant', 'digest', 'off')`),
    // A plan or a charge is always heard of — at worst, in the digest.
    check('notification_preferences_plan_on', sql`not (${t.category} in ('plan', 'rules') and ${t.mode} = 'off')`),
  ],
);

/**
 * E22 / US-104 / FR-227–FR-230, FR-233: a connection to an outside provider — for one space only, with
 * the scopes the person named, the notice they were shown, and an end date. `expired` is read from
 * `expires_at`, never stored.
 */
export const connections = pgTable(
  'connections',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    provider: text('provider').notNull(),
    scopes: jsonb('scopes').$type<ConnectionScope[]>().notNull(),
    status: text('status').$type<'active' | 'suspended' | 'revoked'>().notNull(),
    /** FR-228: what was shown when the person said yes. */
    noticeVersion: text('notice_version').notNull(),
    consentedBy: uuid('consented_by')
      .notNull()
      .references(() => users.id),
    consentedAt: timestamptz('consented_at').notNull(),
    months: integer('months').notNull(),
    expiresAt: timestamptz('expires_at').notNull(),
    createdAt: timestamptz('created_at').notNull(),
    /** US-105: ended for good — by the person, the provider, or the platform (the event says who and why). */
    revokedAt: timestamptz('revoked_at'),
    /** US-106 / FR-233: whose accounts it may read — fixed by its space's kind, checked by the database. */
    holder: text('holder').$type<AccountHolder>().notNull(),
    /** E24 / FR-249: up to when the last successful read went; the next starts seven days before it. */
    syncedThrough: timestamptz('synced_through'),
  },
  (t) => [
    index('connections_space_idx').on(t.spaceId, t.createdAt),
    check('connections_revoked_dated', sql`(${t.status} = 'revoked') = (${t.revokedAt} is not null)`),
    check('connections_holder_known', sql`${t.holder} in ('personal', 'business')`),
    check('connections_status_known', sql`${t.status} in ('active', 'suspended', 'revoked')`),
    // AC-22.1, in the database too: never without a scope.
    check('connections_scoped', sql`jsonb_typeof(${t.scopes}) = 'array' and jsonb_array_length(${t.scopes}) > 0`),
    check('connections_months_known', sql`${t.months} in (1, 3, 6, 12)`),
    check('connections_expiry_after_consent', sql`${t.expiresAt} > ${t.consentedAt}`),
  ],
);

/** FR-234: every connection event, with who did it, the notice in force, and when. Never rewritten. */
export const connectionEvents = pgTable(
  'connection_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id').notNull(),
    connectionId: uuid('connection_id')
      .notNull()
      .references(() => connections.id),
    kind: text('kind').$type<ConnectionEventKind>().notNull(),
    actor: text('actor').$type<ConnectionActor>().notNull(),
    actorUserId: uuid('actor_user_id').references(() => users.id),
    noticeVersion: text('notice_version').notNull(),
    reason: text('reason'),
    at: timestamptz('at').notNull(),
  },
  (t) => [
    index('connection_events_connection_idx').on(t.connectionId, t.at),
    check('connection_events_kind_known', sql`${t.kind} in ('consented', 'revoked', 'suspended', 'reconsented')`),
    check('connection_events_actor_known', sql`${t.actor} in ('user', 'provider', 'platform')`),
    check('connection_events_user_acts_as_user', sql`(${t.actor} = 'user') = (${t.actorUserId} is not null)`),
  ],
);

/**
 * The provider's grant for a connection. Kept apart from the connection so that ending access is one
 * delete (FR-231, US-105), and never exported, restored or shown.
 */
export const connectionCredentials = pgTable('connection_credentials', {
  connectionId: uuid('connection_id')
    .primaryKey()
    .references(() => connections.id),
  grant: text('grant').notNull(),
  createdAt: timestamptz('created_at').notNull(),
});

/**
 * US-105: what a provider supplied, as it supplied it — one row per fact, labelled with its provider,
 * scope and fetch time, never rewritten, and kept when the connection ends (FR-235). E23 builds
 * freshness and labels on these; E24 turns transactions into proposals.
 */
export const connectionFacts = pgTable(
  'connection_facts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id').notNull(),
    connectionId: uuid('connection_id')
      .notNull()
      .references(() => connections.id),
    provider: text('provider').notNull(),
    scope: text('scope').$type<ConnectionScope>().notNull(),
    /** The provider's own reference: the same fact read twice is one fact. */
    providerRef: text('provider_ref').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    fetchedAt: timestamptz('fetched_at').notNull(),
    /** US-106: the provider account it is about, and whose that account is. */
    accountRef: text('account_ref').notNull(),
    holder: text('holder').$type<AccountHolder>().notNull(),
    /** US-107 / FR-237: until when it counts as current — its kind's window, fixed when it was fetched. */
    freshUntil: timestamptz('fresh_until').notNull(),
    /** US-108 / FR-243: a transaction's content and its place in that read — the same twice is one transaction. */
    fingerprint: text('fingerprint'),
    /** The fact this one repeats under another reference: kept and shown, never dropped. */
    duplicateOf: uuid('duplicate_of').references((): AnyPgColumn => connectionFacts.id),
  },
  (t) => [
    uniqueIndex('connection_facts_once').on(t.connectionId, t.scope, t.providerRef),
    index('connection_facts_space_idx').on(t.spaceId, t.fetchedAt),
    check('connection_facts_scope_known', sql`${t.scope} in ('accounts', 'balances', 'transactions', 'statements', 'payment_confirmations')`),
    check('connection_facts_holder_known', sql`${t.holder} in ('personal', 'business')`),
    check('connection_facts_window_after_fetch', sql`${t.freshUntil} > ${t.fetchedAt}`),
    index('connection_facts_fingerprint_idx').on(t.spaceId, t.fingerprint),
  ],
);

/**
 * E24 / US-111, FR-252: how each account fared in each read — read, or not available and why — so an outage
 * is reported for the account it hit, not for the whole connection. Kept as it happened.
 */
export const connectionAccountReads = pgTable(
  'connection_account_reads',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id').notNull(),
    connectionId: uuid('connection_id')
      .notNull()
      .references(() => connections.id),
    accountRef: text('account_ref').notNull(),
    outcome: text('outcome').$type<'read' | 'unavailable'>().notNull(),
    reason: text('reason'),
    at: timestamptz('at').notNull(),
  },
  (t) => [
    index('connection_account_reads_idx').on(t.connectionId, t.accountRef, t.at),
    check('connection_account_reads_outcome', sql`${t.outcome} in ('read', 'unavailable') and (${t.outcome} = 'unavailable') = (${t.reason} is not null)`),
  ],
);

/**
 * US-108 / FR-241: "this bank account is my account X" — so the two figures can be compared. A link
 * changes nothing in either: the provider's fact stays as supplied, the books as recorded.
 */
export const providerAccountLinks = pgTable(
  'provider_account_links',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id').notNull(),
    connectionId: uuid('connection_id')
      .notNull()
      .references(() => connections.id),
    accountRef: text('account_ref').notNull(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id),
    linkedBy: uuid('linked_by')
      .notNull()
      .references(() => users.id),
    linkedAt: timestamptz('linked_at').notNull(),
  },
  (t) => [uniqueIndex('provider_account_links_once').on(t.connectionId, t.accountRef), uniqueIndex('provider_account_links_one_per_account').on(t.accountId)],
);

/**
 * US-108 / FR-240, FR-242: a decision about a disagreement, with both figures, their sources and labels
 * as they stood — so the labels outlive the decision. Never rewritten.
 */
export const figureConflictDecisions = pgTable(
  'figure_conflict_decisions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id').notNull(),
    connectionId: uuid('connection_id')
      .notNull()
      .references(() => connections.id),
    accountRef: text('account_ref').notNull(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id),
    providerFactId: uuid('provider_fact_id')
      .notNull()
      .references(() => connectionFacts.id),
    providerAmountMinor: bigint('provider_amount_minor', { mode: 'bigint' }).notNull(),
    providerLabel: text('provider_label').$type<'verified' | 'stale'>().notNull(),
    mineAmountMinor: bigint('mine_amount_minor', { mode: 'bigint' }).notNull(),
    mineLabel: text('mine_label').$type<'computed'>().notNull(),
    asOf: date('as_of', { mode: 'string' }).notNull(),
    decision: text('decision').$type<ConflictDecision>().notNull(),
    note: text('note'),
    decidedBy: uuid('decided_by')
      .notNull()
      .references(() => users.id),
    decidedAt: timestamptz('decided_at').notNull(),
  },
  (t) => [
    index('figure_conflict_decisions_idx').on(t.connectionId, t.accountRef, t.decidedAt),
    check('figure_conflict_decisions_known', sql`${t.decision} in ('provider_correct', 'mine_correct')`),
    check('figure_conflict_decisions_labels', sql`${t.providerLabel} in ('verified', 'stale') and ${t.mineLabel} = 'computed'`),
  ],
);

/**
 * E25 / US-112 / FR-253, FR-254: what a person's credit report says, as they recorded it — labelled as
 * theirs, never verified, never scored. Kept until `retain_until`, then not shown and deleted (AC-25.2).
 */
export const creditRecords = pgTable(
  'credit_records',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    bureau: text('bureau').$type<CreditBureau>().notNull(),
    bureauName: text('bureau_name'),
    reportDate: date('report_date', { mode: 'string' }).notNull(),
    /** FR-254: recorded by the person. An authorised report from a bureau (FR-255) would be another source. */
    source: text('source').$type<'user_recorded'>().notNull().default('user_recorded'),
    note: text('note'),
    retainUntil: date('retain_until', { mode: 'string' }).notNull(),
    recordedBy: uuid('recorded_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamptz('created_at').notNull(),
  },
  (t) => [
    index('credit_records_space_idx').on(t.spaceId, t.reportDate),
    check('credit_records_bureau_known', sql`${t.bureau} in ('transunion', 'datacredito', 'other')`),
    check('credit_records_other_named', sql`${t.bureau} <> 'other' or (${t.bureauName} is not null and btrim(${t.bureauName}) <> '')`),
    check('credit_records_source_known', sql`${t.source} in ('user_recorded')`),
    check('credit_records_retained_after_report', sql`${t.retainUntil} > ${t.reportDate}`),
  ],
);

/** One line of a recorded report: a lender, what kind of credit, and its status as the report states it. */
export const creditRecordItems = pgTable(
  'credit_record_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id').notNull(),
    recordId: uuid('record_id')
      .notNull()
      .references(() => creditRecords.id),
    position: integer('position').notNull(),
    lender: text('lender').notNull(),
    kind: text('kind').$type<CreditItemKind>().notNull(),
    status: text('status').$type<CreditItemStatus>().notNull(),
    currency: text('currency').notNull(),
    balanceMinor: bigint('balance_minor', { mode: 'bigint' }),
    limitMinor: bigint('limit_minor', { mode: 'bigint' }),
    daysLate: integer('days_late'),
  },
  (t) => [
    uniqueIndex('credit_record_items_position').on(t.recordId, t.position),
    check('credit_record_items_kind_known', sql`${t.kind} in ('credit_card', 'loan', 'mortgage', 'vehicle_loan', 'line_of_credit', 'other')`),
    check('credit_record_items_status_known', sql`${t.status} in ('current', 'late', 'closed', 'in_collection', 'written_off', 'disputed')`),
    check('credit_record_items_amounts', sql`coalesce(${t.balanceMinor}, 0) >= 0 and coalesce(${t.limitMinor}, 0) >= 0 and coalesce(${t.daysLate}, 0) >= 0`),
  ],
);

/**
 * E25 / US-113 / FR-256: a dispute over what a report says — tracked, not hoped for. It keeps the lender
 * it is about even after the recorded report it came from is deleted at the end of its retention.
 */
export const creditDisputes = pgTable(
  'credit_disputes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    recordId: uuid('record_id').references(() => creditRecords.id, { onDelete: 'set null' }),
    lender: text('lender').notNull(),
    bureau: text('bureau').$type<CreditBureau>(),
    bureauName: text('bureau_name'),
    claimKind: text('claim_kind').$type<DisputeClaim>().notNull(),
    claim: text('claim').notNull(),
    openedOn: date('opened_on', { mode: 'string' }).notNull(),
    outcome: text('outcome').$type<DisputeOutcome>(),
    outcomeOn: date('outcome_on', { mode: 'string' }),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamptz('created_at').notNull(),
  },
  (t) => [
    index('credit_disputes_space_idx').on(t.spaceId, t.openedOn),
    check('credit_disputes_claim_known', sql`${t.claimKind} in ('not_mine', 'wrong_balance', 'wrong_status', 'already_paid', 'duplicate', 'other')`),
    check('credit_disputes_outcome_known', sql`${t.outcome} is null or ${t.outcome} in ('corrected', 'partly_corrected', 'rejected', 'withdrawn')`),
    check('credit_disputes_outcome_dated', sql`(${t.outcome} is null) = (${t.outcomeOn} is null)`),
    check('credit_disputes_outcome_after_opening', sql`${t.outcomeOn} is null or ${t.outcomeOn} >= ${t.openedOn}`),
  ],
);

/** FR-256: one step of a dispute — sent, received, evidence, a note, its opening and its outcome. Never rewritten. */
export const creditDisputeEvents = pgTable(
  'credit_dispute_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id').notNull(),
    disputeId: uuid('dispute_id')
      .notNull()
      .references(() => creditDisputes.id),
    position: integer('position').notNull(),
    kind: text('kind').$type<DisputeEventKind>().notNull(),
    occurredOn: date('occurred_on', { mode: 'string' }).notNull(),
    party: text('party').$type<DisputeParty>(),
    summary: text('summary').notNull(),
    /** For what was sent: when a reply is expected — so silence shows. */
    expectedBy: date('expected_by', { mode: 'string' }),
    documentId: uuid('document_id').references(() => documents.id),
    recordedBy: uuid('recorded_by')
      .notNull()
      .references(() => users.id),
    recordedAt: timestamptz('recorded_at').notNull(),
  },
  (t) => [
    uniqueIndex('credit_dispute_events_position').on(t.disputeId, t.position),
    check('credit_dispute_events_kind_known', sql`${t.kind} in ('opened', 'sent', 'received', 'evidence', 'note', 'outcome')`),
    check('credit_dispute_events_party_known', sql`${t.party} is null or ${t.party} in ('me', 'bureau', 'lender', 'other')`),
    check('credit_dispute_events_expected_on_sent', sql`${t.expectedBy} is null or (${t.kind} = 'sent' and ${t.expectedBy} >= ${t.occurredOn})`),
    check('credit_dispute_events_evidence_has_file', sql`(${t.kind} = 'evidence') = (${t.documentId} is not null)`),
  ],
);

/**
 * E25 / US-114 / FR-258: an insurance policy as the person holds it — insurer, what it covers in their
 * words, and where that coverage came from. Its periods are its terms; how it stands is read from them.
 */
export const insurancePolicies = pgTable(
  'insurance_policies',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    insurer: text('insurer').notNull(),
    policyNumber: text('policy_number'),
    kind: text('kind').$type<PolicyKind>().notNull(),
    insured: text('insured').notNull(),
    /** FR-258: the coverage, as written by whoever provided it — and who that was. */
    coverage: text('coverage'),
    coverageSource: text('coverage_source').$type<CoverageSource>().notNull().default('user_entered'),
    currency: text('currency').notNull(),
    sumInsuredMinor: bigint('sum_insured_minor', { mode: 'bigint' }),
    premiumMinor: bigint('premium_minor', { mode: 'bigint' }),
    premiumCadence: text('premium_cadence').$type<PremiumCadence>(),
    /** Ended on purpose by the person — not lapsed. */
    endedOn: date('ended_on', { mode: 'string' }),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamptz('created_at').notNull(),
  },
  (t) => [
    index('insurance_policies_space_idx').on(t.spaceId),
    check('insurance_policies_kind_known', sql`${t.kind} in ('health', 'life', 'vehicle', 'home', 'business', 'travel', 'other')`),
    // Only the person enters coverage until an insurer partner exists (FR-258).
    check('insurance_policies_source_known', sql`${t.coverageSource} in ('user_entered')`),
    check('insurance_policies_cadence_known', sql`${t.premiumCadence} is null or ${t.premiumCadence} in ('monthly', 'quarterly', 'semiannual', 'annual', 'single')`),
    check('insurance_policies_amounts', sql`coalesce(${t.sumInsuredMinor}, 0) >= 0 and coalesce(${t.premiumMinor}, 0) >= 0`),
  ],
);

/** One period of cover; a renewal is a new term. */
export const insurancePolicyTerms = pgTable(
  'insurance_policy_terms',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id').notNull(),
    policyId: uuid('policy_id')
      .notNull()
      .references(() => insurancePolicies.id),
    startsOn: date('starts_on', { mode: 'string' }).notNull(),
    endsOn: date('ends_on', { mode: 'string' }).notNull(),
    recordedBy: uuid('recorded_by')
      .notNull()
      .references(() => users.id),
    recordedAt: timestamptz('recorded_at').notNull(),
  },
  (t) => [uniqueIndex('insurance_policy_terms_once').on(t.policyId, t.startsOn), check('insurance_policy_terms_order', sql`${t.endsOn} > ${t.startsOn}`)],
);

/** US-114 / FR-259: a claim under a policy — what happened, and its statuses by who reported them. */
export const insuranceClaims = pgTable(
  'insurance_claims',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id').notNull(),
    policyId: uuid('policy_id')
      .notNull()
      .references(() => insurancePolicies.id),
    claimNumber: text('claim_number'),
    incidentOn: date('incident_on', { mode: 'string' }).notNull(),
    description: text('description').notNull(),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamptz('created_at').notNull(),
  },
  (t) => [index('insurance_claims_policy_idx').on(t.policyId)],
);

/** FR-259, AC-25.4: each status says who reported it — the insurer, or the person — and the two are never merged. Never rewritten. */
export const insuranceClaimStatuses = pgTable(
  'insurance_claim_statuses',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id').notNull(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => insuranceClaims.id),
    status: text('status').$type<ClaimStatus>().notNull(),
    source: text('source').$type<ClaimStatusSource>().notNull(),
    reportedOn: date('reported_on', { mode: 'string' }).notNull(),
    note: text('note'),
    recordedBy: uuid('recorded_by').references(() => users.id),
    recordedAt: timestamptz('recorded_at').notNull(),
  },
  (t) => [
    index('insurance_claim_statuses_claim_idx').on(t.claimId, t.reportedOn),
    check('insurance_claim_statuses_known', sql`${t.status} in ('filed', 'in_review', 'info_requested', 'approved', 'partially_approved', 'denied', 'paid', 'closed')`),
    check('insurance_claim_statuses_source_known', sql`${t.source} in ('insurer', 'user')`),
    // A person reports as themself; an insurer's report comes from no person in UFE.
    check('insurance_claim_statuses_reporter', sql`(${t.source} = 'user') = (${t.recordedBy} is not null)`),
  ],
);

/**
 * E25 / US-115 / FR-261: one month's pension contribution, as the person reported it or copied it from a
 * statement — the source always recorded, the statement's date with it.
 */
export const retirementContributions = pgTable(
  'retirement_contributions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    period: text('period').notNull(),
    employer: text('employer').notNull(),
    currency: text('currency').notNull(),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    salaryMinor: bigint('salary_minor', { mode: 'bigint' }),
    source: text('source').$type<RetirementSource>().notNull(),
    statementOn: date('statement_on', { mode: 'string' }),
    recordedBy: uuid('recorded_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamptz('created_at').notNull(),
  },
  (t) => [
    index('retirement_contributions_space_idx').on(t.spaceId, t.period),
    check('retirement_contributions_period', sql`${t.period} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    check('retirement_contributions_source_known', sql`${t.source} in ('user_reported', 'statement')`),
    check('retirement_contributions_statement_dated', sql`(${t.source} = 'statement') = (${t.statementOn} is not null)`),
    check('retirement_contributions_amounts', sql`${t.amountMinor} > 0 and coalesce(${t.salaryMinor}, 0) >= 0`),
  ],
);

/** FR-261: what the fund held on a day, with the same rule about its source. */
export const retirementBalances = pgTable(
  'retirement_balances',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    fund: text('fund').notNull(),
    asOf: date('as_of', { mode: 'string' }).notNull(),
    currency: text('currency').notNull(),
    balanceMinor: bigint('balance_minor', { mode: 'bigint' }).notNull(),
    source: text('source').$type<RetirementSource>().notNull(),
    statementOn: date('statement_on', { mode: 'string' }),
    recordedBy: uuid('recorded_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamptz('created_at').notNull(),
  },
  (t) => [
    index('retirement_balances_space_idx').on(t.spaceId, t.asOf),
    check('retirement_balances_source_known', sql`${t.source} in ('user_reported', 'statement')`),
    check('retirement_balances_statement_dated', sql`(${t.source} = 'statement') = (${t.statementOn} is not null)`),
    check('retirement_balances_amount', sql`${t.balanceMinor} >= 0`),
  ],
);

/** FR-262: the person's answer to the question a missing month asks — theirs, never a finding. */
export const retirementGapAnswers = pgTable(
  'retirement_gap_answers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    period: text('period').notNull(),
    answer: text('answer').$type<GapAnswer>().notNull(),
    note: text('note'),
    answeredBy: uuid('answered_by')
      .notNull()
      .references(() => users.id),
    answeredAt: timestamptz('answered_at').notNull(),
  },
  (t) => [
    uniqueIndex('retirement_gap_answers_once').on(t.spaceId, t.period),
    check('retirement_gap_answers_period', sql`${t.period} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    check('retirement_gap_answers_known', sql`${t.answer} in ('not_employed', 'employer_did_not_report', 'not_recorded_yet', 'other')`),
  ],
);

/**
 * E27 / US-118 / FR-270: a business's asset register — what it owns to use, where it is, what it cost
 * and, once it goes, when and for how much. Its acquisition is an entry; so is its disposal. Nothing
 * here is edited once written except that a disposal is recorded, once.
 */
export const fixedAssets = pgTable(
  'fixed_assets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    name: text('name').notNull(),
    location: text('location'),
    acquiredOn: date('acquired_on', { mode: 'string' }).notNull(),
    costMinor: bigint('cost_minor', { mode: 'bigint' }).notNull(),
    /** What paid for it: a money account, a loan, the owner's capital. */
    fundingAccountId: uuid('funding_account_id')
      .notNull()
      .references(() => accounts.id),
    acquisitionEntryId: uuid('acquisition_entry_id')
      .notNull()
      .references(() => journalEntries.id),
    disposedOn: date('disposed_on', { mode: 'string' }),
    /** FR-273: what it was sold for; zero when scrapped or given away. */
    proceedsMinor: bigint('proceeds_minor', { mode: 'bigint' }),
    proceedsAccountId: uuid('proceeds_account_id').references(() => accounts.id),
    /** Proceeds less net book value: positive a gain, negative a loss. */
    gainLossMinor: bigint('gain_loss_minor', { mode: 'bigint' }),
    disposalEntryId: uuid('disposal_entry_id').references(() => journalEntries.id),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    idempotencyKey: text('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('fixed_assets_idempotency_key').on(t.spaceId, t.idempotencyKey),
    uniqueIndex('fixed_assets_acquisition_entry').on(t.acquisitionEntryId),
    uniqueIndex('fixed_assets_disposal_entry').on(t.disposalEntryId),
    index('fixed_assets_space_idx').on(t.spaceId),
    check('fixed_assets_name_present', sql`length(btrim(${t.name})) > 0`),
    check('fixed_assets_cost_positive', sql`${t.costMinor} > 0`),
    check('fixed_assets_proceeds_not_negative', sql`${t.proceedsMinor} is null or ${t.proceedsMinor} >= 0`),
    check(
      'fixed_assets_disposal_whole',
      sql`(${t.disposedOn} is null) = (${t.proceedsMinor} is null) and (${t.disposedOn} is null) = (${t.gainLossMinor} is null) and (${t.disposedOn} is null) = (${t.disposalEntryId} is null)`,
    ),
    check('fixed_assets_proceeds_account', sql`(coalesce(${t.proceedsMinor}, 0) > 0) = (${t.proceedsAccountId} is not null)`),
    check('fixed_assets_disposed_after_acquired', sql`${t.disposedOn} is null or ${t.disposedOn} >= ${t.acquiredOn}`),
  ],
);
export type FixedAsset = typeof fixedAssets.$inferSelect;

/**
 * FR-271, FR-272: the policy an asset is depreciated by, versioned. A change is a new version effective
 * from the first month not yet posted — never earlier — so what was posted stays as it was.
 */
export const depreciationPolicies = pgTable(
  'depreciation_policies',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    assetId: uuid('asset_id')
      .notNull()
      .references(() => fixedAssets.id),
    version: integer('version').notNull(),
    /** The first month (`YYYY-MM`) this version applies to. */
    effectiveFrom: text('effective_from').notNull(),
    method: text('method').$type<DepreciationMethod>().notNull(),
    /** Counted from the month of acquisition, not from the change. */
    usefulLifeMonths: integer('useful_life_months').notNull(),
    residualMinor: bigint('residual_minor', { mode: 'bigint' }).notNull(),
    /** Why the policy changed, in the owner's words; none for the first version. */
    reason: text('reason'),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('depreciation_policies_version').on(t.assetId, t.version),
    check('depreciation_policies_version_positive', sql`${t.version} >= 1`),
    check('depreciation_policies_month', sql`${t.effectiveFrom} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    check('depreciation_policies_method_known', sql`${t.method} in ('straight_line', 'declining_balance')`),
    check('depreciation_policies_life', sql`${t.usefulLifeMonths} between 1 and 1200`),
    check('depreciation_policies_residual', sql`${t.residualMinor} >= 0`),
    check('depreciation_policies_reason', sql`(${t.version} = 1) = (${t.reason} is null)`),
  ],
);
export type DepreciationPolicy = typeof depreciationPolicies.$inferSelect;

/** FR-271: one month's depreciation of one asset, posted — the entry it wrote and the policy version it followed. */
export const depreciationPostings = pgTable(
  'depreciation_postings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    assetId: uuid('asset_id')
      .notNull()
      .references(() => fixedAssets.id),
    period: text('period').notNull(),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    policyVersion: integer('policy_version').notNull(),
    entryId: uuid('entry_id')
      .notNull()
      .references(() => journalEntries.id),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('depreciation_postings_month').on(t.assetId, t.period),
    uniqueIndex('depreciation_postings_entry').on(t.entryId),
    check('depreciation_postings_month_format', sql`${t.period} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    check('depreciation_postings_amount', sql`${t.amountMinor} > 0`),
  ],
);
export type DepreciationPosting = typeof depreciationPostings.$inferSelect;

/** FR-274: a loss of value the owner judged, in their own words — recorded and labelled as a judgement. */
export const assetImpairments = pgTable(
  'asset_impairments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    assetId: uuid('asset_id')
      .notNull()
      .references(() => fixedAssets.id),
    impairedOn: date('impaired_on', { mode: 'string' }).notNull(),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    basis: text('basis').notNull(),
    entryId: uuid('entry_id')
      .notNull()
      .references(() => journalEntries.id),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    idempotencyKey: text('idempotency_key').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('asset_impairments_idempotency_key').on(t.spaceId, t.idempotencyKey),
    uniqueIndex('asset_impairments_entry').on(t.entryId),
    check('asset_impairments_amount', sql`${t.amountMinor} > 0`),
    check('asset_impairments_basis', sql`length(btrim(${t.basis})) >= 10`),
  ],
);
export type AssetImpairment = typeof assetImpairments.$inferSelect;

/**
 * E27 / US-119 / FR-275, FR-276: an accrual, prepayment or deferred item and its release schedule — the
 * amount spread over months, summing exactly. An accrual's bill, when it comes, settles it: the posted
 * accrual is reversed, the actual is posted, and the difference is kept and shown until it is explained.
 */
export const accrualItems = pgTable(
  'accrual_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    kind: text('kind').$type<AccrualKind>().notNull(),
    description: text('description').notNull(),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    /** The expense it is (accrual, prepayment) or the income it is (deferred income). */
    counterAccountId: uuid('counter_account_id')
      .notNull()
      .references(() => accounts.id),
    /** The money account the prepayment was paid from or the deferred income received into; none for an accrual. */
    moneyAccountId: uuid('money_account_id').references(() => accounts.id),
    /** When it was recorded — for a prepayment or deferral, the day the money moved. */
    recognizedOn: date('recognized_on', { mode: 'string' }).notNull(),
    /** The entry that moved the money; none for an accrual. */
    openingEntryId: uuid('opening_entry_id').references(() => journalEntries.id),
    firstMonth: text('first_month').notNull(),
    months: integer('months').notNull(),
    /** FR-276: an accrual's bill — what it really came to, and the difference from the estimate. */
    settledOn: date('settled_on', { mode: 'string' }),
    actualMinor: bigint('actual_minor', { mode: 'bigint' }),
    differenceMinor: bigint('difference_minor', { mode: 'bigint' }),
    paymentAccountId: uuid('payment_account_id').references(() => accounts.id),
    /** The entry reversing what was accrued, linked here; none when nothing had been posted yet. */
    reversalEntryId: uuid('reversal_entry_id').references(() => journalEntries.id),
    actualEntryId: uuid('actual_entry_id').references(() => journalEntries.id),
    /** AC-27.6: a difference stays in view until someone explains it, in their words. */
    differenceNote: text('difference_note'),
    differenceNotedAt: timestamptz('difference_noted_at'),
    differenceNotedBy: uuid('difference_noted_by').references(() => users.id),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    idempotencyKey: text('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('accrual_items_idempotency_key').on(t.spaceId, t.idempotencyKey),
    index('accrual_items_space_idx').on(t.spaceId),
    check('accrual_items_kind_known', sql`${t.kind} in ('accrual', 'prepayment', 'deferred_income')`),
    check('accrual_items_description', sql`length(btrim(${t.description})) > 0`),
    check('accrual_items_amount', sql`${t.amountMinor} > 0`),
    check('accrual_items_month', sql`${t.firstMonth} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    check('accrual_items_months', sql`${t.months} between 1 and 120`),
    check('accrual_items_money', sql`(${t.kind} = 'accrual') = (${t.moneyAccountId} is null) and (${t.kind} = 'accrual') = (${t.openingEntryId} is null)`),
    check(
      'accrual_items_settlement',
      sql`(${t.settledOn} is null) = (${t.actualMinor} is null) and (${t.settledOn} is null) = (${t.differenceMinor} is null) and (${t.settledOn} is null or ${t.kind} = 'accrual')`,
    ),
    check('accrual_items_actual', sql`${t.actualMinor} is null or ${t.actualMinor} >= 0`),
    check('accrual_items_payment', sql`(coalesce(${t.actualMinor}, 0) > 0) = (${t.paymentAccountId} is not null) and (coalesce(${t.actualMinor}, 0) > 0) = (${t.actualEntryId} is not null)`),
    check('accrual_items_note', sql`(${t.differenceNote} is null) = (${t.differenceNotedAt} is null) and (${t.differenceNote} is null or ${t.settledOn} is not null)`),
  ],
);
export type AccrualItem = typeof accrualItems.$inferSelect;

/** FR-275: one month of an item's schedule, posted — never more in total than the item's amount. */
export const accrualReleases = pgTable(
  'accrual_releases',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    itemId: uuid('item_id')
      .notNull()
      .references(() => accrualItems.id),
    period: text('period').notNull(),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    entryId: uuid('entry_id')
      .notNull()
      .references(() => journalEntries.id),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('accrual_releases_month').on(t.itemId, t.period),
    uniqueIndex('accrual_releases_entry').on(t.entryId),
    check('accrual_releases_month_format', sql`${t.period} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    check('accrual_releases_amount', sql`${t.amountMinor} > 0`),
  ],
);
export type AccrualRelease = typeof accrualReleases.$inferSelect;

/**
 * E27 / US-120 / FR-277: how a business revalues what it holds or owes in other currencies — the
 * balances named one by one, where the closing rate comes from, and the account the difference is
 * posted to. Versioned: a change is a new version, and each revaluation names the version it followed.
 */
export const fxPolicies = pgTable(
  'fx_policies',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    version: integer('version').notNull(),
    /** In the owner's words: "Banco Central, tasa de venta al cierre". */
    rateSource: text('rate_source').notNull(),
    postingAccountId: uuid('posting_account_id')
      .notNull()
      .references(() => accounts.id),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('fx_policies_version').on(t.spaceId, t.version),
    check('fx_policies_version_positive', sql`${t.version} >= 1`),
    check('fx_policies_rate_source', sql`length(btrim(${t.rateSource})) > 0`),
  ],
);
export type FxPolicy = typeof fxPolicies.$inferSelect;

/** FR-277, FR-278: the balances a policy version names — monetary, in another currency, and nothing else (0075). */
export const fxPolicyAccounts = pgTable(
  'fx_policy_accounts',
  {
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    policyId: uuid('policy_id')
      .notNull()
      .references(() => fxPolicies.id),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id),
  },
  (t) => [primaryKey({ columns: [t.policyId, t.accountId] })],
);

/**
 * FR-278, AC-27.4: one month's revaluation of one currency — the rate and its source, the policy version,
 * each balance before and after, and the single new entry that moved them. History is never touched.
 */
export const fxRevaluations = pgTable(
  'fx_revaluations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    policyId: uuid('policy_id')
      .notNull()
      .references(() => fxPolicies.id),
    month: text('month').notNull(),
    currency: text('currency').notNull(),
    rate: text('rate').notNull(),
    rateSource: text('rate_source').notNull(),
    /** None when every balance already stood at the closing rate. */
    entryId: uuid('entry_id').references(() => journalEntries.id),
    lines: jsonb('lines')
      .$type<{ accountId: string; foreignMinor: string; bookBeforeMinor: string; bookAfterMinor: string; adjustmentMinor: string }[]>()
      .notNull(),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('fx_revaluations_month').on(t.spaceId, t.month, t.currency),
    uniqueIndex('fx_revaluations_entry').on(t.entryId),
    check('fx_revaluations_month_format', sql`${t.month} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    check('fx_revaluations_currency', sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check('fx_revaluations_rate', sql`${t.rate} ~ '^(0|[1-9][0-9]{0,6})([.][0-9]{1,6})?$'`),
  ],
);
export type FxRevaluation = typeof fxRevaluations.$inferSelect;

/** E27 / US-121 / FR-279: a cost centre or a project — a name a business slices its results by. */
export const dimensionValues = pgTable(
  'dimension_values',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    kind: text('kind').$type<DimensionKind>().notNull(),
    name: text('name').notNull(),
    archivedAt: timestamptz('archived_at'),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('dimension_values_name').on(t.spaceId, t.kind, sql`lower(${t.name})`),
    check('dimension_values_kind_known', sql`${t.kind} in ('cost_centre', 'project')`),
    check('dimension_values_name_present', sql`length(btrim(${t.name})) > 0`),
  ],
);
export type DimensionValue = typeof dimensionValues.$inferSelect;

/**
 * FR-279: which cost centre or project a line of an entry belongs to — one of each kind at most. The
 * amounts stay in the immutable ledger; this only says which part of the business they were for, so it
 * can be set after the fact (every change is in the audit trail).
 */
export const lineDimensions = pgTable(
  'line_dimensions',
  {
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    /**
     * No foreign key: one would let Postgres answer an attempt to truncate the journal before the ledger's
     * own refusal does (INV-02). Trigger 0076 checks the line exists, is this space's, and is a result line.
     */
    lineId: uuid('line_id').notNull(),
    kind: text('kind').$type<DimensionKind>().notNull(),
    valueId: uuid('value_id')
      .notNull()
      .references(() => dimensionValues.id),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    assignedAt: timestamptz('assigned_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.lineId, t.kind] }), index('line_dimensions_value_idx').on(t.valueId), check('line_dimensions_kind_known', sql`${t.kind} in ('cost_centre', 'project')`)],
);

/** FR-279: each cost centre's or project's own budget for a month — what it may spend and what it should bring in. */
export const dimensionBudgets = pgTable(
  'dimension_budgets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    valueId: uuid('value_id')
      .notNull()
      .references(() => dimensionValues.id),
    month: text('month').notNull(),
    expenseMinor: bigint('expense_minor', { mode: 'bigint' }).notNull(),
    incomeMinor: bigint('income_minor', { mode: 'bigint' }).notNull(),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('dimension_budgets_month').on(t.valueId, t.month),
    check('dimension_budgets_month_format', sql`${t.month} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    check('dimension_budgets_amounts', sql`${t.expenseMinor} >= 0 and ${t.incomeMinor} >= 0`),
  ],
);

/**
 * FR-280: a commitment — an order placed, a job agreed — tracked before any bill exists. It is never an
 * entry and never a payable: it moves no balance, and shows only as committed against a budget until
 * a bill arrives for it or it is called off.
 */
export const commitments = pgTable(
  'commitments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    description: text('description').notNull(),
    supplierId: uuid('supplier_id').references(() => suppliers.id),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    expectedOn: date('expected_on', { mode: 'string' }).notNull(),
    costCentreId: uuid('cost_centre_id').references(() => dimensionValues.id),
    projectId: uuid('project_id').references(() => dimensionValues.id),
    state: text('state').$type<CommitmentState>().notNull().default('open'),
    billId: uuid('bill_id').references(() => supplierBills.id),
    closedNote: text('closed_note'),
    closedAt: timestamptz('closed_at'),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    idempotencyKey: text('idempotency_key').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('commitments_idempotency_key').on(t.spaceId, t.idempotencyKey),
    check('commitments_state_known', sql`${t.state} in ('open', 'billed', 'cancelled')`),
    check('commitments_amount', sql`${t.amountMinor} > 0`),
    check('commitments_description', sql`length(btrim(${t.description})) > 0`),
    check('commitments_closed', sql`(${t.state} = 'open') = (${t.closedAt} is null) and (${t.billId} is null or ${t.state} = 'billed')`),
    check('commitments_somewhere', sql`${t.costCentreId} is not null or ${t.projectId} is not null`),
  ],
);
export type Commitment = typeof commitments.$inferSelect;

/** E28 / US-122 / FR-281: a class of items valued alike — "Repuestos", "Bebidas". */
export const itemClasses = pgTable(
  'item_classes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    name: text('name').notNull(),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('item_classes_name').on(t.spaceId, sql`lower(${t.name})`), check('item_classes_name_present', sql`length(btrim(${t.name})) > 0`)],
);
export type ItemClass = typeof itemClasses.$inferSelect;

/**
 * FR-281, FR-283: the valuation method a class of items is costed by, versioned — each with the date it
 * was decided, the person who reviewed it, and the effect its adoption had on the stock's value, posted
 * in that period and never pushed back into earlier ones. `classId` null: items without a class.
 */
export const valuationMethods = pgTable(
  'valuation_methods',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    classId: uuid('class_id').references(() => itemClasses.id),
    version: integer('version').notNull(),
    method: text('method').$type<ValuationMethod>().notNull(),
    decidedOn: date('decided_on', { mode: 'string' }).notNull(),
    /** The person who reviewed the choice, by name — the owner's accountant, say. */
    reviewerName: text('reviewer_name').notNull(),
    reason: text('reason'),
    /** What adopting it moved the stock's value by: positive up, negative down. */
    effectMinor: bigint('effect_minor', { mode: 'bigint' }).notNull(),
    entryId: uuid('entry_id').references(() => journalEntries.id),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('valuation_methods_version').on(t.spaceId, sql`coalesce(${t.classId}, '00000000-0000-0000-0000-000000000000'::uuid)`, t.version),
    check('valuation_methods_known', sql`${t.method} in ('weighted_average', 'fifo')`),
    check('valuation_methods_version_positive', sql`${t.version} >= 1`),
    check('valuation_methods_reviewer', sql`length(btrim(${t.reviewerName})) > 0`),
    check('valuation_methods_effect_entry', sql`(${t.effectMinor} = 0) = (${t.entryId} is null)`),
  ],
);
export type ValuationMethodVersion = typeof valuationMethods.$inferSelect;

/**
 * E28 / US-123 / FR-284: freight, duty, insurance and the like, spread over the goods they brought in by a
 * stated basis. The charges are paid from money accounts; the goods' cost rises by exactly their total.
 */
export const landedCosts = pgTable(
  'landed_costs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    landedOn: date('landed_on', { mode: 'string' }).notNull(),
    reference: text('reference'),
    basis: text('basis').$type<LandedCostBasis>().notNull(),
    totalChargesMinor: bigint('total_charges_minor', { mode: 'bigint' }).notNull(),
    entryId: uuid('entry_id')
      .notNull()
      .references(() => journalEntries.id),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    idempotencyKey: text('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('landed_costs_idempotency_key').on(t.spaceId, t.idempotencyKey),
    check('landed_costs_basis_known', sql`${t.basis} in ('value', 'quantity')`),
    check('landed_costs_total', sql`${t.totalChargesMinor} > 0`),
  ],
);
export type LandedCost = typeof landedCosts.$inferSelect;

/** FR-284: each charge — what it was, what it cost, what paid it. */
export const landedCostCharges = pgTable(
  'landed_cost_charges',
  {
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    landedCostId: uuid('landed_cost_id')
      .notNull()
      .references(() => landedCosts.id),
    lineNo: integer('line_no').notNull(),
    description: text('description').notNull(),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    moneyAccountId: uuid('money_account_id')
      .notNull()
      .references(() => accounts.id),
  },
  (t) => [
    primaryKey({ columns: [t.landedCostId, t.lineNo] }),
    check('landed_cost_charges_amount', sql`${t.amountMinor} > 0`),
    check('landed_cost_charges_description', sql`length(btrim(${t.description})) > 0`),
  ],
);

/** FR-284, INV-35: each purchase's share of the charges, with the basis it was weighed by; the shares sum to the charges. */
export const landedCostAllocations = pgTable(
  'landed_cost_allocations',
  {
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    landedCostId: uuid('landed_cost_id')
      .notNull()
      .references(() => landedCosts.id),
    purchaseMovementId: uuid('purchase_movement_id')
      .notNull()
      .references(() => stockMovements.id),
    itemId: uuid('item_id')
      .notNull()
      .references(() => items.id),
    /** The weight it was given: its value in minor units, or its quantity in thousandths. */
    weight: bigint('weight', { mode: 'bigint' }).notNull(),
    allocatedMinor: bigint('allocated_minor', { mode: 'bigint' }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.landedCostId, t.purchaseMovementId] }),
    check('landed_cost_allocations_weight', sql`${t.weight} > 0`),
    check('landed_cost_allocations_amount', sql`${t.allocatedMinor} >= 0`),
  ],
);

/**
 * E28 / FR-285: where a business keeps stock — the shop, the warehouse, the van. Each business has one
 * default (its name is the reader's word for "main"); stock is held per location, and a total is always
 * their sum.
 */
export const stockLocations = pgTable(
  'stock_locations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    /** Null only for the default location, named in the reader's language. */
    name: text('name'),
    isDefault: boolean('is_default').notNull().default(false),
    archivedAt: timestamptz('archived_at'),
    actorUserId: uuid('actor_user_id').references(() => users.id),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('stock_locations_one_default').on(t.spaceId).where(sql`${t.isDefault}`),
    uniqueIndex('stock_locations_name').on(t.spaceId, sql`lower(${t.name})`),
    check('stock_locations_named', sql`${t.isDefault} or length(btrim(coalesce(${t.name}, ''))) > 0`),
    check('stock_locations_default_open', sql`not ${t.isDefault} or ${t.archivedAt} is null`),
  ],
);
export type StockLocation = typeof stockLocations.$inferSelect;

/**
 * FR-286: stock moving between two locations. It changes no value — no entry, no movement of cost — and
 * while sent but not received it is in transit, counted at neither end but still in the total.
 */
export const stockTransfers = pgTable(
  'stock_transfers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    itemId: uuid('item_id')
      .notNull()
      .references(() => items.id),
    fromLocationId: uuid('from_location_id')
      .notNull()
      .references(() => stockLocations.id),
    toLocationId: uuid('to_location_id')
      .notNull()
      .references(() => stockLocations.id),
    quantityMilli: bigint('quantity_milli', { mode: 'bigint' }).notNull(),
    state: text('state').$type<TransferState>().notNull().default('in_transit'),
    sentOn: date('sent_on', { mode: 'string' }).notNull(),
    receivedOn: date('received_on', { mode: 'string' }),
    note: text('note'),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    receivedBy: uuid('received_by').references(() => users.id),
    idempotencyKey: text('idempotency_key').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('stock_transfers_idempotency_key').on(t.spaceId, t.idempotencyKey),
    index('stock_transfers_item_idx').on(t.itemId),
    check('stock_transfers_state_known', sql`${t.state} in ('in_transit', 'received')`),
    check('stock_transfers_two_places', sql`${t.fromLocationId} <> ${t.toLocationId}`),
    check('stock_transfers_quantity', sql`${t.quantityMilli} > 0`),
    check('stock_transfers_received', sql`(${t.state} = 'received') = (${t.receivedOn} is not null) and (${t.receivedOn} is null or ${t.receivedOn} >= ${t.sentOn})`),
  ],
);
export type StockTransfer = typeof stockTransfers.$inferSelect;

/** FR-287: a count of one location on a day. */
export const stockCounts = pgTable(
  'stock_counts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    locationId: uuid('location_id')
      .notNull()
      .references(() => stockLocations.id),
    countedOn: date('counted_on', { mode: 'string' }).notNull(),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    idempotencyKey: text('idempotency_key').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('stock_counts_idempotency_key').on(t.spaceId, t.idempotencyKey)],
);
export type StockCount = typeof stockCounts.$inferSelect;

/**
 * FR-287: each item counted — what the books expected there, what was counted, and the variance, which is
 * either adjusted into the books or carried with a reason. It is never left unexplained.
 */
export const stockCountLines = pgTable(
  'stock_count_lines',
  {
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    countId: uuid('count_id')
      .notNull()
      .references(() => stockCounts.id),
    itemId: uuid('item_id')
      .notNull()
      .references(() => items.id),
    expectedMilli: bigint('expected_milli', { mode: 'bigint' }).notNull(),
    countedMilli: bigint('counted_milli', { mode: 'bigint' }).notNull(),
    varianceMilli: bigint('variance_milli', { mode: 'bigint' }).notNull(),
    resolution: text('resolution').$type<CountResolution>(),
    reason: text('reason'),
    adjustmentMovementId: uuid('adjustment_movement_id').references(() => stockMovements.id),
    resolvedBy: uuid('resolved_by').references(() => users.id),
    resolvedAt: timestamptz('resolved_at'),
  },
  (t) => [
    primaryKey({ columns: [t.countId, t.itemId] }),
    check('stock_count_lines_counted', sql`${t.countedMilli} >= 0 and ${t.expectedMilli} >= 0`),
    check('stock_count_lines_variance', sql`${t.varianceMilli} = ${t.countedMilli} - ${t.expectedMilli}`),
    check('stock_count_lines_resolution_known', sql`${t.resolution} is null or ${t.resolution} in ('matched', 'adjusted', 'carried')`),
    check('stock_count_lines_matched', sql`(${t.varianceMilli} = 0) = (${t.resolution} is not distinct from 'matched')`),
    check('stock_count_lines_adjusted', sql`(${t.resolution} is not distinct from 'adjusted') = (${t.adjustmentMovementId} is not null)`),
    check('stock_count_lines_carried', sql`${t.resolution} is distinct from 'carried' or length(btrim(coalesce(${t.reason}, ''))) >= 5`),
  ],
);


/**
 * E28 / US-124 / FR-288: a consolidation — several businesses seen together, owned by the person who
 * made it. It is a report definition, never a ledger: no entry, line or balance of it is stored (INV-37).
 * Its tables name their businesses `entity_id`, not `space_id`, so nothing of it travels in a business's
 * own export or belongs to its books.
 */
export const consolidationGroups = pgTable(
  'consolidation_groups',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerUserId: uuid('owner_user_id')
      .notNull()
      .references(() => users.id),
    name: text('name').notNull(),
    /** The currency the whole is shown in; each business converts to it at its stated rate. */
    presentationCurrency: text('presentation_currency').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('consolidation_groups_owner_idx').on(t.ownerUserId),
    check('consolidation_groups_name', sql`length(btrim(${t.name})) > 0`),
    check('consolidation_groups_currency', sql`${t.presentationCurrency} ~ '^[A-Z]{3}$'`),
  ],
);
export type ConsolidationGroup = typeof consolidationGroups.$inferSelect;

/** FR-290: each business in a consolidation, with the rate it converts at and where that rate came from. */
export const consolidationMembers = pgTable(
  'consolidation_members',
  {
    groupId: uuid('group_id')
      .notNull()
      .references(() => consolidationGroups.id, { onDelete: 'cascade' }),
    entityId: uuid('entity_id')
      .notNull()
      .references(() => spaces.id, { onDelete: 'cascade' }),
    /** Presentation units per unit of the business's own currency; "1" when they are the same. */
    rate: text('rate').notNull(),
    rateSource: text('rate_source').notNull(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.groupId, t.entityId] }),
    check('consolidation_members_rate', sql`${t.rate} ~ '^(0|[1-9][0-9]{0,6})([.][0-9]{1,6})?$' and ${t.rate} !~ '^0([.]0+)?$'`),
    check('consolidation_members_source', sql`length(btrim(${t.rateSource})) > 0`),
  ],
);

/**
 * FR-289: an intercompany elimination — a report adjustment between the group's businesses, in the
 * presentation currency. It lives here, and only here: it is never posted into any business's books.
 */
export const consolidationEliminations = pgTable(
  'consolidation_eliminations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    groupId: uuid('group_id')
      .notNull()
      .references(() => consolidationGroups.id, { onDelete: 'cascade' }),
    description: text('description').notNull(),
    /** The day it applies to: in a period's results when within it, in a position when on or before it. */
    effectiveOn: date('effective_on', { mode: 'string' }).notNull(),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [check('consolidation_eliminations_description', sql`length(btrim(${t.description})) > 0`)],
);

export const consolidationEliminationLines = pgTable(
  'consolidation_elimination_lines',
  {
    eliminationId: uuid('elimination_id')
      .notNull()
      .references(() => consolidationEliminations.id, { onDelete: 'cascade' }),
    lineNo: integer('line_no').notNull(),
    entityId: uuid('entity_id')
      .notNull()
      .references(() => spaces.id, { onDelete: 'cascade' }),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    direction: text('direction').$type<'debit' | 'credit'>().notNull(),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.eliminationId, t.lineNo] }),
    check('consolidation_elimination_lines_direction', sql`${t.direction} in ('debit', 'credit')`),
    check('consolidation_elimination_lines_amount', sql`${t.amountMinor} > 0`),
  ],
);

/**
 * E29 / US-127 / FR-295, FR-296: a scenario someone saved — what they believed would happen, to be held
 * against what did. It is a record of a belief: it never changes the books, and it is never recommended.
 */
export const scenarios = pgTable(
  'scenarios',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    name: text('name').notNull(),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [index('scenarios_space_idx').on(t.spaceId), check('scenarios_name', sql`length(btrim(${t.name})) > 0`)],
);
export type Scenario = typeof scenarios.$inferSelect;

/**
 * FR-296: one version of a scenario, frozen as saved — the inputs as the person changed them, the months it
 * covered, the money it started from, its own path and, always beside it, the baseline (INV-38).
 */
export const scenarioVersions = pgTable(
  'scenario_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    scenarioId: uuid('scenario_id')
      .notNull()
      .references(() => scenarios.id),
    version: integer('version').notNull(),
    asOf: date('as_of', { mode: 'string' }).notNull(),
    months: jsonb('months').$type<string[]>().notNull(),
    startCashMinor: bigint('start_cash_minor', { mode: 'bigint' }).notNull(),
    overrides: jsonb('overrides').$type<{ exclude: string[]; scale: Record<string, number> }>().notNull(),
    /** The inputs as they stood when saved, each with what the person did to it. */
    assumptions: jsonb('assumptions').$type<{ id: string; kind: string; label: string | null; totalMinor: string; flags: string[]; excluded: boolean; percent: number }[]>().notNull(),
    series: jsonb('series').$type<string[]>().notNull(),
    baselineSeries: jsonb('baseline_series').$type<string[]>().notNull(),
    note: text('note'),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('scenario_versions_version').on(t.scenarioId, t.version),
    check('scenario_versions_version_positive', sql`${t.version} >= 1`),
    // INV-38: a saved path always carries its baseline, month for month.
    check(
      'scenario_versions_baseline',
      sql`jsonb_typeof(${t.baselineSeries}) = 'array' and jsonb_array_length(${t.baselineSeries}) = jsonb_array_length(${t.series}) and jsonb_array_length(${t.series}) = jsonb_array_length(${t.months}) and jsonb_array_length(${t.months}) between 1 and 12`,
    ),
  ],
);
export type ScenarioVersion = typeof scenarioVersions.$inferSelect;

/**
 * E30 / US-128 / FR-300: a claim the household and a business hold on each other — "my loan to the
 * shop" on one side, "the owner's loan" on the other — declared by the person, so a combined view can set
 * it aside rather than count it twice. The person's own definition: `entity_id`, not `space_id`, so it
 * belongs to neither space's records (FR-299: no shared store of combined figures).
 */
export const combinedLinks = pgTable(
  'combined_links',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerUserId: uuid('owner_user_id')
      .notNull()
      .references(() => users.id),
    householdEntityId: uuid('household_entity_id')
      .notNull()
      .references(() => spaces.id, { onDelete: 'cascade' }),
    householdAccountId: uuid('household_account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    businessEntityId: uuid('business_entity_id')
      .notNull()
      .references(() => spaces.id, { onDelete: 'cascade' }),
    businessAccountId: uuid('business_account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    description: text('description').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('combined_links_owner_idx').on(t.ownerUserId),
    uniqueIndex('combined_links_pair').on(t.ownerUserId, t.householdAccountId, t.businessAccountId),
    check('combined_links_description', sql`length(btrim(${t.description})) > 0`),
  ],
);

/**
 * E31 / US-131 / FR-307: something a reviewer raises in a business — a flag on a month, an account or
 * an entry, or a request for a document. Raising one posts nothing; whoever keeps the books answers it
 * (for a document, with the attachment), or the person who raised it withdraws it.
 */
export const reviewItems = pgTable(
  'review_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    kind: text('kind').$type<'flag' | 'document_request'>().notNull(),
    targetKind: text('target_kind').$type<'month' | 'account' | 'entry'>().notNull(),
    /** The account or entry it is about; null for a month. No foreign key: either kind of record. */
    targetId: uuid('target_id'),
    /** YYYY-MM, for a flag or request about a month. */
    month: text('month'),
    note: text('note').notNull(),
    raisedByUserId: uuid('raised_by_user_id')
      .notNull()
      .references(() => users.id),
    state: text('state').$type<'open' | 'answered' | 'withdrawn'>().notNull().default('open'),
    answer: text('answer'),
    attachmentId: uuid('attachment_id').references(() => attachments.id),
    settledByUserId: uuid('settled_by_user_id').references(() => users.id),
    settledAt: timestamptz('settled_at'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('review_items_space_idx').on(t.spaceId, t.state, t.createdAt),
    check('review_items_kind_known', sql`${t.kind} in ('flag', 'document_request')`),
    check('review_items_state_known', sql`${t.state} in ('open', 'answered', 'withdrawn')`),
    check('review_items_target_known', sql`${t.targetKind} in ('month', 'account', 'entry')`),
    check('review_items_target_shape', sql`(${t.targetKind} = 'month') = (${t.month} is not null and ${t.targetId} is null) and (${t.targetKind} = 'month' or ${t.targetId} is not null)`),
    check('review_items_month_format', sql`${t.month} is null or ${t.month} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    check('review_items_note_present', sql`length(btrim(${t.note})) between 1 and 1000`),
    check('review_items_settled', sql`(${t.state} = 'open') = (${t.settledAt} is null) and (${t.state} = 'open') = (${t.settledByUserId} is null)`),
    check('review_items_answer_iff_answered', sql`(${t.state} = 'answered') = (${t.answer} is not null)`),
    check('review_items_attachment_answers_request', sql`${t.attachmentId} is null or (${t.kind} = 'document_request' and ${t.state} = 'answered')`),
  ],
);

/** E31 / FR-307: a comment on something raised — kept as written, never edited or removed. */
export const reviewComments = pgTable(
  'review_comments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    itemId: uuid('item_id')
      .notNull()
      .references(() => reviewItems.id),
    authorUserId: uuid('author_user_id')
      .notNull()
      .references(() => users.id),
    body: text('body').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [index('review_comments_item_idx').on(t.itemId, t.createdAt), check('review_comments_body_present', sql`length(btrim(${t.body})) between 1 and 2000`)],
);

/**
 * E31 / FR-307: a month's close, prepared — the checklist as the preparer saw it, with their note. It
 * locks nothing: only someone who may close does, and the close itself is the existing one (US-054).
 */
export const closePreparations = pgTable(
  'close_preparations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    month: text('month').notNull(),
    preparedByUserId: uuid('prepared_by_user_id')
      .notNull()
      .references(() => users.id),
    note: text('note'),
    /** What the checklist said when it was prepared: whether it could close, and what still blocked it. */
    canClose: boolean('can_close').notNull(),
    blockers: jsonb('blockers').$type<{ kind: string }[]>().notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('close_preparations_space_idx').on(t.spaceId, t.month, t.createdAt),
    check('close_preparations_month_format', sql`${t.month} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    check('close_preparations_note_length', sql`${t.note} is null or length(${t.note}) <= 1000`),
  ],
);

/**
 * E32 / FR-317: every interaction with the assistant — what it was asked about, which records it was
 * shown, what it said, and how it ended — kept as written, for grounding and refusal-quality review.
 * The only table the assistant writes.
 */
export const assistantInteractions = pgTable(
  'assistant_interactions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    kind: text('kind').$type<'explain' | 'ask' | 'draft'>().notNull(),
    /** What it was about: a figure key, an account, a question. */
    subject: text('subject').notNull(),
    locale: text('locale').notNull(),
    /** The record references it was handed, and which of them it cited. */
    evidenceRefs: text('evidence_refs').array().notNull(),
    citedRefs: text('cited_refs').array().notNull(),
    /** SHA-256 of exactly what was sent, so a case can be replayed against the same input. */
    requestHash: text('request_hash').notNull(),
    model: text('model'),
    outcome: text('outcome').$type<'answered' | 'withheld' | 'refused' | 'unavailable'>().notNull(),
    /** Why it was withheld or refused: an uncited answer, a number not in the records, a model refusal… */
    reason: text('reason'),
    output: text('output'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('assistant_interactions_space_idx').on(t.spaceId, t.createdAt),
    check('assistant_interactions_kind_known', sql`${t.kind} in ('explain', 'ask', 'draft')`),
    check('assistant_interactions_outcome_known', sql`${t.outcome} in ('answered', 'withheld', 'refused', 'unavailable')`),
    check('assistant_interactions_request_hash', sql`${t.requestHash} ~ '^[0-9a-f]{64}$'`),
  ],
);

/**
 * E32 / US-134 / FR-312, FR-318: something the assistant drafted from a person's own words — today, a
 * purchase. It is a draft until that person records it through the ordinary form (is_draft turns false
 * only then, linked to what they recorded) or throws it away. A draft is never in the books, so no total
 * can count it (AC-32.1), and nothing applies it on its own, at any confidence.
 */
export const assistantDrafts = pgTable(
  'assistant_drafts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    interactionId: uuid('interaction_id')
      .notNull()
      .references(() => assistantInteractions.id),
    kind: text('kind').$type<'spend'>().notNull(),
    /** What the person wrote, as they wrote it. */
    sourceText: text('source_text').notNull(),
    proposal: jsonb('proposal').$type<{ payee: string | null; spentOn: string; amountMinor: string; amountText: string; paymentAccountId: string; categoryAccountId: string }>().notNull(),
    /** How sure the assistant said it was — shown, and never a reason to skip the person's confirmation. */
    confidence: text('confidence').$type<'high' | 'low'>().notNull(),
    isDraft: boolean('is_draft').notNull().default(true),
    status: text('status').$type<'pending' | 'converted' | 'discarded'>().notNull().default('pending'),
    /** The purchase the person recorded from it, once they did. */
    spendId: uuid('spend_id').references(() => spends.id),
    decidedAt: timestamptz('decided_at'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('assistant_drafts_space_idx').on(t.spaceId, t.status, t.createdAt),
    check('assistant_drafts_kind_known', sql`${t.kind} in ('spend')`),
    check('assistant_drafts_status_known', sql`${t.status} in ('pending', 'converted', 'discarded')`),
    check('assistant_drafts_confidence_known', sql`${t.confidence} in ('high', 'low')`),
    // FR-312: a draft stops being one only when the person turns it into a record of their own.
    check('assistant_drafts_converted', sql`(${t.status} = 'converted') = (not ${t.isDraft}) and (${t.status} = 'converted') = (${t.spendId} is not null)`),
    check('assistant_drafts_decided', sql`(${t.status} = 'pending') = (${t.decidedAt} is null)`),
  ],
);

/**
 * E21 / FR-219: one domain's published figures for a span of dates. Platform data, not any space's:
 * every space calculates from the same rule sets. A set is written as a draft, activated once every
 * figure is cited (AC-21.5), and from then on never edited — a correction is a new version that
 * supersedes it (FR-225); withdrawal is final (FR-226).
 */
export const ruleSets = pgTable(
  'rule_sets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    domain: text('domain').$type<RuleDomain>().notNull(),
    version: integer('version').notNull(),
    title: text('title').notNull(),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    values: jsonb('values').$type<Record<string, unknown>>().notNull(),
    /** What the set does not cover, said plainly. */
    limitations: text('limitations').notNull(),
    status: text('status').$type<RuleSetStatus>().notNull().default('draft'),
    /** FR-219: the professional who checked it; empty until one signs (US-102). */
    reviewerName: text('reviewer_name'),
    reviewedOn: date('reviewed_on'),
    /** FR-220: past this day the set refuses new calculations and its figures show stale. */
    reviewDueOn: date('review_due_on').notNull(),
    createdAt: timestamptz('created_at').notNull(),
    activatedAt: timestamptz('activated_at'),
    supersededAt: timestamptz('superseded_at'),
    supersededBy: uuid('superseded_by'),
    withdrawnAt: timestamptz('withdrawn_at'),
    withdrawnReason: text('withdrawn_reason'),
  },
  (t) => [
    uniqueIndex('rule_sets_domain_version').on(t.domain, t.version),
    check('rule_sets_domain_known', sql`${t.domain} in ('isr_salaried', 'tss_contributions', 'christmas_salary', 'itbis', 'tax_applicability', 'tax_deadlines', 'ecf_contingency')`),
    check('rule_sets_status_known', sql`${t.status} in ('draft', 'active', 'superseded', 'withdrawn')`),
    check('rule_sets_span', sql`${t.effectiveTo} is null or ${t.effectiveTo} >= ${t.effectiveFrom}`),
    check('rule_sets_activated', sql`(${t.status} = 'draft') = (${t.activatedAt} is null)`),
    check('rule_sets_superseded', sql`(${t.supersededAt} is null) = (${t.supersededBy} is null)`),
    check('rule_sets_withdrawn', sql`(${t.status} = 'withdrawn') = (${t.withdrawnAt} is not null and ${t.withdrawnReason} is not null)`),
    check('rule_sets_reviewed', sql`(${t.reviewerName} is null) = (${t.reviewedOn} is null)`),
  ],
);

/**
 * FR-221: one cited fact — one figure of a rule set, one authority, one document, the day it was read,
 * and how sure it is. A figure may have several rows (an official text and the notices that apply it).
 */
export const ruleSources = pgTable(
  'rule_sources',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ruleSetId: uuid('rule_set_id')
      .notNull()
      .references(() => ruleSets.id),
    /** Which of the set's figures this row cites. */
    factKey: text('fact_key').notNull(),
    fact: text('fact').notNull(),
    authority: text('authority').notNull(),
    documentRef: text('document_ref').notNull(),
    url: text('url'),
    retrievedOn: date('retrieved_on').notNull(),
    confidence: text('confidence').$type<SourceConfidence>().notNull(),
    reviewerName: text('reviewer_name'),
    createdAt: timestamptz('created_at').notNull(),
  },
  (t) => [index('rule_sources_set_idx').on(t.ruleSetId, t.factKey), check('rule_sources_confidence_known', sql`${t.confidence} in ('official', 'secondary', 'unverified')`)],
);

/**
 * E21 / US-102: a professional's signature on a rule set — their name and credential, what they checked
 * in their own words, which figures it covers, when they checked it and when it must be checked again.
 * A signature is never edited; a re-review is a new row. Only a review covering every figure signs the
 * whole set and moves its review date (FR-219, FR-220).
 */
export const ruleReviews = pgTable(
  'rule_reviews',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ruleSetId: uuid('rule_set_id')
      .notNull()
      .references(() => ruleSets.id),
    reviewerName: text('reviewer_name').notNull(),
    /** Their profession and licence, as they give it. */
    reviewerCredential: text('reviewer_credential').notNull(),
    /** What they checked, in their own words — never a template. */
    scope: text('scope').notNull(),
    factKeys: text('fact_keys').array().notNull(),
    reviewedOn: date('reviewed_on').notNull(),
    reviewDueOn: date('review_due_on').notNull(),
    createdAt: timestamptz('created_at').notNull(),
  },
  (t) => [
    index('rule_reviews_set_idx').on(t.ruleSetId, t.reviewedOn),
    check('rule_reviews_named', sql`btrim(${t.reviewerName}) <> '' and btrim(${t.reviewerCredential}) <> ''`),
    check('rule_reviews_scope', sql`char_length(btrim(${t.scope})) >= 20`),
    check('rule_reviews_facts', sql`cardinality(${t.factKeys}) > 0`),
    check('rule_reviews_due', sql`${t.reviewDueOn} > ${t.reviewedOn}`),
  ],
);

/**
 * E21 / US-103 / FR-222: a figure drawn from a rule set — an ITBIS, TSS or ISR amount a person asked
 * for. Posted once and never changed: a correction is a new row that `corrects` it, recomputed from
 * the same inputs under the corrected rule set, and the difference is read from the two.
 */
export const ruleFigures = pgTable(
  'rule_figures',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    ruleSetId: uuid('rule_set_id')
      .notNull()
      .references(() => ruleSets.id),
    domain: text('domain').$type<CalculableDomain>().notNull(),
    /** The day the figure is for; it picks the rule set in force. */
    day: date('day').notNull(),
    inputs: jsonb('inputs').$type<RuleFigureInputs>().notNull(),
    result: jsonb('result').$type<Record<string, string>>().notNull(),
    /** Who asked for it; null for a recomputation made by a correction. */
    createdBy: uuid('created_by').references(() => users.id),
    createdAt: timestamptz('created_at').notNull(),
    idempotencyKey: text('idempotency_key'),
    /** The figure this one replaces, when it is a correction. */
    correctsId: uuid('corrects_id').references((): AnyPgColumn => ruleFigures.id),
    /** The incident whose correction produced it. */
    incidentId: uuid('incident_id').references((): AnyPgColumn => ruleIncidents.id),
  },
  (t) => [
    index('rule_figures_space_idx').on(t.spaceId, t.createdAt),
    index('rule_figures_set_idx').on(t.ruleSetId),
    uniqueIndex('rule_figures_idempotency').on(t.spaceId, t.idempotencyKey),
    // A figure is corrected once; a later fix corrects the correction.
    uniqueIndex('rule_figures_corrected_once').on(t.correctsId),
    check('rule_figures_domain_known', sql`${t.domain} in ('itbis', 'tss_contributions', 'isr_salaried')`),
    check('rule_figures_origin', sql`(${t.correctsId} is null and ${t.incidentId} is null and ${t.createdBy} is not null and ${t.idempotencyKey} is not null) or (${t.correctsId} is not null and ${t.incidentId} is not null and ${t.createdBy} is null and ${t.idempotencyKey} is null)`),
  ],
);

/**
 * E21 / US-103 / FR-223, FR-224, AC-21.2: a defect in a rule set, handled by the remediation protocol.
 * Opening it contains the set at once — no new figure from it, and its figures read-only and labelled —
 * without a release. Then: assessed within 24 hours, the affected told within 48, their figures
 * recomputed within 5 days, and the whole of it recorded and reviewed before it closes.
 */
export const ruleIncidents = pgTable(
  'rule_incidents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ruleSetId: uuid('rule_set_id')
      .notNull()
      .references(() => ruleSets.id),
    /** What is wrong, as reported. */
    defect: text('defect').notNull(),
    openedAt: timestamptz('opened_at').notNull(),
    assessedAt: timestamptz('assessed_at'),
    assessment: text('assessment'),
    /** The assessment's verdict: false means no defect after all, and the incident closes without a correction. */
    confirmed: boolean('confirmed'),
    affectedFigures: integer('affected_figures'),
    affectedSpaces: integer('affected_spaces'),
    notifiedAt: timestamptz('notified_at'),
    notifiedPeople: integer('notified_people'),
    correctedAt: timestamptz('corrected_at'),
    /** The rule set the figures were recomputed under. */
    correctionSetId: uuid('correction_set_id').references(() => ruleSets.id),
    correctedFigures: integer('corrected_figures'),
    reviewedAt: timestamptz('reviewed_at'),
    /** The record: what happened, why, and what changes so it does not happen again. */
    review: text('review'),
  },
  (t) => [
    index('rule_incidents_set_idx').on(t.ruleSetId, t.openedAt),
    // One incident at a time per rule set.
    uniqueIndex('rule_incidents_one_open').on(t.ruleSetId).where(sql`${t.reviewedAt} is null`),
    check('rule_incidents_defect', sql`char_length(btrim(${t.defect})) >= 20`),
    check('rule_incidents_assessed', sql`(${t.assessedAt} is null) = (${t.assessment} is null) and (${t.assessedAt} is null) = (${t.confirmed} is null)`),
    check('rule_incidents_notified', sql`${t.notifiedAt} is null or (${t.confirmed} and ${t.assessedAt} <= ${t.notifiedAt})`),
    check('rule_incidents_corrected', sql`(${t.correctedAt} is null) = (${t.correctionSetId} is null) and (${t.correctedAt} is null or (${t.notifiedAt} is not null and ${t.notifiedAt} <= ${t.correctedAt}))`),
    check('rule_incidents_reviewed', sql`(${t.reviewedAt} is null) = (${t.review} is null) and (${t.reviewedAt} is null or ${t.correctedAt} is not null or ${t.confirmed} = false)`),
  ],
);

/**
 * Quick win / Ley 139-97: the Dominican public holidays as the Ministerio de Trabajo published them,
 * one row per observed day, each with where it was read. A platform table, maintained each November
 * when the next year's calendar comes out; obligations and reminders read it to say when a due date
 * falls on a day nobody works.
 */
export const holidays = pgTable(
  'holidays',
  {
    observedOn: date('observed_on').primaryKey(),
    key: text('key').$type<HolidayKey>().notNull(),
    originalOn: date('original_on').notNull(),
    sourceUrl: text('source_url').notNull(),
    sourceTitle: text('source_title').notNull(),
    retrievedOn: date('retrieved_on').notNull(),
    confidence: text('confidence').$type<SourceConfidence>().notNull(),
  },
  (t) => [
    uniqueIndex('holidays_once_a_year').on(t.key, t.originalOn),
    check('holidays_key_known', sql`${t.key} in ('new_year', 'epiphany', 'altagracia', 'duarte', 'independence', 'good_friday', 'labour_day', 'corpus_christi', 'restoration', 'mercedes', 'constitution', 'christmas')`),
    check('holidays_confidence_known', sql`${t.confidence} in ('official', 'secondary', 'unverified')`),
    // Ley 139-97 moves a holiday at most to a nearby Monday.
    check('holidays_moved_near', sql`abs(${t.observedOn} - ${t.originalOn}) <= 3`),
  ],
);

/**
 * E20 / FR-217: a business's employee. Who they are; what they are paid lives in `employeeTerms`, dated, so a
 * raise is a new row from its date and never an overwrite.
 */
export const employees = pgTable(
  'employees',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    name: text('name').notNull(),
    /** The cédula, digits only; null when not given. */
    taxId: text('tax_id'),
    startedOn: date('started_on').notNull(),
    endedOn: date('ended_on'),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    idempotencyKey: text('idempotency_key').notNull(),
    createdAt: timestamptz('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('employees_idempotency').on(t.spaceId, t.idempotencyKey),
    check('employees_name', sql`length(btrim(${t.name})) > 0`),
    check('employees_tax_id', sql`${t.taxId} is null or ${t.taxId} ~ '^[0-9]{11}$'`),
    check('employees_dates', sql`${t.endedOn} is null or ${t.endedOn} >= ${t.startedOn}`),
  ],
);

/** E20 / FR-217: what an employee is paid from a date — a change is a new row, never an edit. */
export const employeeTerms = pgTable(
  'employee_terms',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    employeeId: uuid('employee_id')
      .notNull()
      .references(() => employees.id),
    effectiveFrom: date('effective_from').notNull(),
    monthlySalaryMinor: bigint('monthly_salary_minor', { mode: 'bigint' }).notNull(),
    /** Paid once a month, or by quincena. */
    frequency: text('frequency').$type<PayFrequency>().notNull(),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamptz('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('employee_terms_once_a_day').on(t.employeeId, t.effectiveFrom),
    check('employee_terms_salary', sql`${t.monthlySalaryMinor} > 0`),
    check('employee_terms_frequency', sql`${t.frequency} in ('monthly', 'twice_monthly')`),
  ],
);

/**
 * E20 / US-097 / FR-209, FR-216: one payroll for a period — a month, or one of its two quincenas. Drawn from
 * exactly one TSS and one ISR rule set in force on the pay date; a draft can be discarded, a finalised run is
 * posted and never changes. Its totals must equal the sum of its payslips and its postings to be finalised.
 */
export const payrollRuns = pgTable(
  'payroll_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    /** YYYY-MM. */
    period: text('period').notNull(),
    frequency: text('frequency').$type<PayFrequency>().notNull(),
    /** 0 for a monthly run; 1 or 2 for the first or second quincena. */
    part: integer('part').notNull(),
    payDate: date('pay_date').notNull(),
    status: text('status').$type<'draft' | 'finalised'>().notNull(),
    tssRuleSetId: uuid('tss_rule_set_id')
      .notNull()
      .references(() => ruleSets.id),
    isrRuleSetId: uuid('isr_rule_set_id')
      .notNull()
      .references(() => ruleSets.id),
    grossMinor: bigint('gross_minor', { mode: 'bigint' }).notNull(),
    employeeDeductionsMinor: bigint('employee_deductions_minor', { mode: 'bigint' }).notNull(),
    netMinor: bigint('net_minor', { mode: 'bigint' }).notNull(),
    employerContributionsMinor: bigint('employer_contributions_minor', { mode: 'bigint' }).notNull(),
    entryId: uuid('entry_id').references(() => journalEntries.id),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    idempotencyKey: text('idempotency_key').notNull(),
    createdAt: timestamptz('created_at').notNull(),
    finalisedAt: timestamptz('finalised_at'),
  },
  (t) => [
    uniqueIndex('payroll_runs_idempotency').on(t.spaceId, t.idempotencyKey),
    // One run per period and part.
    uniqueIndex('payroll_runs_once').on(t.spaceId, t.period, t.part),
    check('payroll_runs_period', sql`${t.period} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    check('payroll_runs_part', sql`(${t.frequency} = 'monthly' and ${t.part} = 0) or (${t.frequency} = 'twice_monthly' and ${t.part} in (1, 2))`),
    check('payroll_runs_status', sql`${t.status} in ('draft', 'finalised')`),
    check('payroll_runs_net', sql`${t.netMinor} = ${t.grossMinor} - ${t.employeeDeductionsMinor}`),
    check('payroll_runs_posted', sql`(${t.status} = 'finalised') = (${t.entryId} is not null and ${t.finalisedAt} is not null)`),
  ],
);

/**
 * E20 / US-097 / FR-209: one employee's payslip in a run — every figure, and the two rule sets that produced
 * them. Kept as computed; a finalised run's payslips never change.
 */
export const payrollPayslips = pgTable(
  'payroll_payslips',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    runId: uuid('run_id')
      .notNull()
      .references(() => payrollRuns.id),
    employeeId: uuid('employee_id')
      .notNull()
      .references(() => employees.id),
    /** The terms the pay was drawn from. */
    termsId: uuid('terms_id')
      .notNull()
      .references(() => employeeTerms.id),
    grossMinor: bigint('gross_minor', { mode: 'bigint' }).notNull(),
    sfsEmployeeMinor: bigint('sfs_employee_minor', { mode: 'bigint' }).notNull(),
    afpEmployeeMinor: bigint('afp_employee_minor', { mode: 'bigint' }).notNull(),
    isrMinor: bigint('isr_minor', { mode: 'bigint' }).notNull(),
    netMinor: bigint('net_minor', { mode: 'bigint' }).notNull(),
    sfsEmployerMinor: bigint('sfs_employer_minor', { mode: 'bigint' }).notNull(),
    afpEmployerMinor: bigint('afp_employer_minor', { mode: 'bigint' }).notNull(),
    tssRuleSetId: uuid('tss_rule_set_id')
      .notNull()
      .references(() => ruleSets.id),
    isrRuleSetId: uuid('isr_rule_set_id')
      .notNull()
      .references(() => ruleSets.id),
    createdAt: timestamptz('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('payroll_payslips_once').on(t.runId, t.employeeId),
    index('payroll_payslips_employee_idx').on(t.employeeId),
    check('payroll_payslips_net', sql`${t.netMinor} = ${t.grossMinor} - ${t.sfsEmployeeMinor} - ${t.afpEmployeeMinor} - ${t.isrMinor}`),
    check('payroll_payslips_positive', sql`${t.grossMinor} > 0 and ${t.sfsEmployeeMinor} >= 0 and ${t.afpEmployeeMinor} >= 0 and ${t.isrMinor} >= 0 and ${t.sfsEmployerMinor} >= 0 and ${t.afpEmployerMinor} >= 0`),
  ],
);

/**
 * E20 / US-098 / FR-210, AC-20.1: a payslip worked out again under the rule sets that now apply to its pay
 * date — a new record linked to the original, which never changes. The difference is read from the two.
 */
export const payrollRecomputations = pgTable(
  'payroll_recomputations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    payslipId: uuid('payslip_id')
      .notNull()
      .references(() => payrollPayslips.id),
    tssRuleSetId: uuid('tss_rule_set_id')
      .notNull()
      .references(() => ruleSets.id),
    isrRuleSetId: uuid('isr_rule_set_id')
      .notNull()
      .references(() => ruleSets.id),
    grossMinor: bigint('gross_minor', { mode: 'bigint' }).notNull(),
    sfsEmployeeMinor: bigint('sfs_employee_minor', { mode: 'bigint' }).notNull(),
    afpEmployeeMinor: bigint('afp_employee_minor', { mode: 'bigint' }).notNull(),
    isrMinor: bigint('isr_minor', { mode: 'bigint' }).notNull(),
    netMinor: bigint('net_minor', { mode: 'bigint' }).notNull(),
    sfsEmployerMinor: bigint('sfs_employer_minor', { mode: 'bigint' }).notNull(),
    afpEmployerMinor: bigint('afp_employer_minor', { mode: 'bigint' }).notNull(),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamptz('created_at').notNull(),
  },
  (t) => [
    // Once per payslip per pair of rule sets: asking again is the same answer.
    uniqueIndex('payroll_recomputations_once').on(t.payslipId, t.tssRuleSetId, t.isrRuleSetId),
    check('payroll_recomputations_net', sql`${t.netMinor} = ${t.grossMinor} - ${t.sfsEmployeeMinor} - ${t.afpEmployeeMinor} - ${t.isrMinor}`),
  ],
);

/**
 * E20 / US-100: a month's TSS contributions as paid — what the posted runs owed, and the one payment that
 * moved the payable (Dr TSS por pagar, Cr the account it left from). Paid is not confirmed (FR-213).
 */
export const payrollContributions = pgTable(
  'payroll_contributions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    period: text('period').notNull(),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    paidOn: date('paid_on').notNull(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id),
    entryId: uuid('entry_id')
      .notNull()
      .references(() => journalEntries.id),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamptz('created_at').notNull(),
  },
  (t) => [
    // The payable moves once for a month (AC-20.5).
    uniqueIndex('payroll_contributions_once').on(t.spaceId, t.period),
    check('payroll_contributions_period', sql`${t.period} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    check('payroll_contributions_positive', sql`${t.amountMinor} > 0`),
  ],
);

/**
 * E20 / US-100 / FR-218, INV-24: what the TSS confirmed for a month's payment, as the employer read it. A
 * contribution is confirmed at most once; any further confirmation is kept as a conflict, never applied.
 */
export const contributionConfirmations = pgTable(
  'contribution_confirmations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    contributionId: uuid('contribution_id')
      .notNull()
      .references(() => payrollContributions.id),
    reference: text('reference').notNull(),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    confirmedOn: date('confirmed_on').notNull(),
    outcome: text('outcome').$type<'confirmed' | 'conflict'>().notNull(),
    // A request sent twice is one confirmation, not a conflict.
    idempotencyKey: text('idempotency_key').notNull(),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamptz('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('contribution_confirmations_once').on(t.contributionId).where(sql`${t.outcome} = 'confirmed'`),
    uniqueIndex('contribution_confirmations_idempotency').on(t.spaceId, t.idempotencyKey),
    check('contribution_confirmations_outcome', sql`${t.outcome} in ('confirmed', 'conflict')`),
    check('contribution_confirmations_amount', sql`${t.amountMinor} >= 0`),
    check('contribution_confirmations_reference', sql`length(btrim(${t.reference})) between 1 and 80`),
  ],
);

/**
 * E16 / US-085: one run of the tax questionnaire — the rule set version it was read against and what it
 * came to: a category, or indeterminate with the question it stopped on (FR-175, FR-176).
 */
export const taxDeterminations = pgTable(
  'tax_determinations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    ruleSetId: uuid('rule_set_id')
      .notNull()
      .references(() => ruleSets.id),
    outcome: text('outcome').$type<'determined' | 'indeterminate'>().notNull(),
    category: text('category').$type<TaxCategory>(),
    itbisRegistered: boolean('itbis_registered'),
    unresolvedQuestion: text('unresolved_question').$type<TaxQuestion>(),
    unresolvedReason: text('unresolved_reason').$type<'unsure' | 'not_covered'>(),
    /** US-087: the determination this one revises, and the one question whose answer changed. */
    revisesId: uuid('revises_id').references((): AnyPgColumn => taxDeterminations.id),
    revisedQuestion: text('revised_question').$type<TaxQuestion>(),
    idempotencyKey: text('idempotency_key').notNull(),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamptz('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('tax_determinations_idempotency').on(t.spaceId, t.idempotencyKey),
    index('tax_determinations_space_idx').on(t.spaceId, t.createdAt),
    check('tax_determinations_outcome', sql`${t.outcome} in ('determined', 'indeterminate')`),
    check('tax_determinations_category', sql`${t.category} is null or ${t.category} in ('individual_ordinary', 'company_ordinary', 'individual_rst', 'company_rst')`),
    check(
      'tax_determinations_shape',
      sql`(${t.outcome} = 'determined') = (${t.category} is not null and ${t.itbisRegistered} is not null and ${t.unresolvedQuestion} is null and ${t.unresolvedReason} is null)`,
    ),
    check('tax_determinations_revision', sql`(${t.revisesId} is null) = (${t.revisedQuestion} is null)`),
    check('tax_determinations_unresolved', sql`(${t.outcome} = 'indeterminate') = (${t.unresolvedQuestion} is not null and ${t.unresolvedReason} is not null)`),
  ],
);

/** FR-175: each question of a determination — the answer given and the rule row it was matched to. */
export const taxDeterminationSteps = pgTable(
  'tax_determination_steps',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    determinationId: uuid('determination_id')
      .notNull()
      .references(() => taxDeterminations.id),
    position: integer('position').notNull(),
    question: text('question').$type<TaxQuestion>().notNull(),
    answer: text('answer').notNull(),
    ruleRow: text('rule_row'),
  },
  (t) => [
    uniqueIndex('tax_determination_steps_question').on(t.determinationId, t.question),
    check('tax_determination_steps_question_known', sql`${t.question} in ('legal_form', 'regime', 'itbis')`),
  ],
);

/**
 * E16 / FR-173, FR-174, FR-177: the tax profile as the taxpayer confirmed it, from a date. A change is a
 * new row from its own date; the earlier one stays, so past figures keep the values then in force (FR-178).
 */
export const taxProfiles = pgTable(
  'tax_profiles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    determinationId: uuid('determination_id')
      .notNull()
      .references(() => taxDeterminations.id),
    taxId: text('tax_id').notNull(),
    category: text('category').$type<TaxCategory>().notNull(),
    itbisRegistered: boolean('itbis_registered').notNull(),
    /** What the business does, in the taxpayer's words; never used to infer anything (FR-174). */
    activity: text('activity'),
    effectiveFrom: date('effective_from').notNull(),
    /** FR-174: for each field, whether the taxpayer stated it or confirmed it. */
    fieldSources: jsonb('field_sources').$type<Record<string, 'stated' | 'confirmed'>>().notNull(),
    confirmedAt: timestamptz('confirmed_at').notNull(),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamptz('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('tax_profiles_from').on(t.spaceId, t.effectiveFrom),
    check('tax_profiles_tax_id', sql`${t.taxId} ~ '^([0-9]{9}|[0-9]{11})$'`),
    check('tax_profiles_category', sql`${t.category} in ('individual_ordinary', 'company_ordinary', 'individual_rst', 'company_rst')`),
    check('tax_profiles_activity', sql`${t.activity} is null or length(btrim(${t.activity})) between 1 and 200`),
  ],
);

/**
 * E17 / FR-188: an obligation the taxpayer says they completed outside UFE — filed at the DGII's Oficina
 * Virtual, say. The record is theirs: it says who reported it and when, and UFE never claims it was filed.
 */
export const obligationCompletions = pgTable(
  'obligation_completions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    obligation: text('obligation').$type<TaxObligation>().notNull(),
    /** The calendar period it covers: `YYYY-MM`, `YYYY`, or a fiscal year `from/to`. */
    period: text('period').notNull(),
    completedOn: date('completed_on').notNull(),
    note: text('note'),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamptz('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('obligation_completions_once').on(t.spaceId, t.obligation, t.period),
    check('obligation_completions_obligation', sql`${t.obligation} in ('ir3', 'f606', 'f607', 'it1', 'ir1', 'ir2')`),
    check('obligation_completions_note', sql`${t.note} is null or length(btrim(${t.note})) between 1 and 200`),
  ],
);

/**
 * E18 / US-091: a declaration draft — a snapshot of an estimate with its evidence, for the taxpayer to
 * file themself or hand to a professional. Never a filing: nothing here is ever submitted (FR-189,
 * AC-18.4). It keeps the rule set versions and the profile used, so a reviewer can reproduce every
 * figure (FR-190), and is kept as made; generating again makes a new one.
 */
export const declarationDrafts = pgTable(
  'declaration_drafts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    obligation: text('obligation').$type<TaxObligation>().notNull(),
    period: text('period').notNull(),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => taxProfiles.id),
    itbisRuleSetId: uuid('itbis_rule_set_id')
      .notNull()
      .references(() => ruleSets.id),
    deadlinesRuleSetId: uuid('deadlines_rule_set_id').references(() => ruleSets.id),
    /** The estimate and the evidence list as they stood when the draft was made. */
    snapshot: jsonb('snapshot').$type<Record<string, unknown>>().notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamptz('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('declaration_drafts_idempotency').on(t.spaceId, t.idempotencyKey),
    index('declaration_drafts_space_idx').on(t.spaceId, t.createdAt),
    check('declaration_drafts_obligation', sql`${t.obligation} in ('it1')`),
    check('declaration_drafts_period', sql`${t.period} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
  ],
);

/** E18 / FR-193: the states a balance-in-favour claim moves through, as the taxpayer reports them. */
export const TAX_CLAIM_STATES = ['preparing', 'submitted', 'in_review', 'resolved', 'rejected'] as const;
export type TaxClaimState = (typeof TAX_CLAIM_STATES)[number];

/**
 * E18 / US-092: a balance in favour the taxpayer is claiming back, tracked as a process they report. It
 * has no ledger effect and is never an asset (FR-195): UFE only keeps what the taxpayer said.
 */
export const taxClaims = pgTable(
  'tax_claims',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    obligation: text('obligation').$type<TaxObligation>().notNull(),
    period: text('period').notNull(),
    /** The amount the taxpayer says they are claiming. */
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    draftId: uuid('draft_id').references(() => declarationDrafts.id),
    idempotencyKey: text('idempotency_key').notNull(),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamptz('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('tax_claims_idempotency').on(t.spaceId, t.idempotencyKey),
    check('tax_claims_obligation', sql`${t.obligation} in ('it1')`),
    check('tax_claims_period', sql`${t.period} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    check('tax_claims_amount', sql`${t.amountMinor} > 0`),
  ],
);

/**
 * FR-194, FR-196: each thing the taxpayer reported about a claim — a state, or a document they attached.
 * A rejection carries the reason they were given and the route they may follow; UFE gives no opinion.
 */
export const taxClaimEvents = pgTable(
  'tax_claim_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => taxClaims.id),
    kind: text('kind').$type<'state' | 'document'>().notNull(),
    /** The state reported; for a document, the state it was attached in. */
    state: text('state').$type<TaxClaimState>().notNull(),
    reportedOn: date('reported_on').notNull(),
    note: text('note'),
    reason: text('reason'),
    disputeRoute: text('dispute_route'),
    documentId: uuid('document_id').references(() => documents.id),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamptz('created_at').notNull(),
  },
  (t) => [
    index('tax_claim_events_claim_idx').on(t.claimId, t.createdAt),
    check('tax_claim_events_kind', sql`${t.kind} in ('state', 'document')`),
    check('tax_claim_events_state', sql`${t.state} in ('preparing', 'submitted', 'in_review', 'resolved', 'rejected')`),
    check('tax_claim_events_document', sql`(${t.kind} = 'document') = (${t.documentId} is not null)`),
    // A rejection says why, in the taxpayer's words; nothing else carries a reason or a route.
    check('tax_claim_events_rejection', sql`(${t.kind} = 'state' and ${t.state} = 'rejected') = (${t.reason} is not null) and (${t.disputeRoute} is null or ${t.reason} is not null)`),
    check('tax_claim_events_texts', sql`(${t.note} is null or length(btrim(${t.note})) between 1 and 500) and (${t.reason} is null or length(btrim(${t.reason})) between 1 and 500) and (${t.disputeRoute} is null or length(btrim(${t.disputeRoute})) between 1 and 300)`),
  ],
);

/**
 * E19 / US-093: an electronic fiscal document issued from a sale. The row is what was put up for signing —
 * the sale as it stood, with its e-NCF — and never changes (INV-22); its state is the last transition.
 * A sale may have a second document only after a rejection, as a new draft (FR-208): `generation` counts them.
 */
export const ecfDocuments = pgTable(
  'ecf_documents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    saleId: uuid('sale_id')
      .notNull()
      .references(() => sales.id),
    generation: integer('generation').notNull(),
    encf: text('encf').notNull(),
    ecfType: text('ecf_type').notNull(),
    /** US-096 / FR-207: a corrective document (credit note) names the accepted one it corrects, and why. */
    correctsId: uuid('corrects_id').references((): AnyPgColumn => ecfDocuments.id),
    reason: text('reason'),
    /** The document's content as it went for signing: issuer, buyer, lines and totals. */
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamptz('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('ecf_documents_idempotency').on(t.spaceId, t.idempotencyKey),
    uniqueIndex('ecf_documents_sale_generation').on(t.saleId, t.generation).where(sql`${t.correctsId} is null`),
    uniqueIndex('ecf_documents_correction_generation').on(t.correctsId, t.generation).where(sql`${t.correctsId} is not null`),
    check('ecf_documents_generation', sql`${t.generation} >= 1`),
    check('ecf_documents_encf', sql`${t.encf} ~ '^E(31|32|34|44|45|46)[0-9]{10}$' and substr(${t.encf}, 2, 2) = ${t.ecfType}`),
    // A credit note corrects an accepted document and says why; an invoice corrects nothing.
    check('ecf_documents_correction', sql`(${t.correctsId} is not null) = (${t.ecfType} = '34') and (${t.correctsId} is not null) = (${t.reason} is not null) and (${t.reason} is null or length(btrim(${t.reason})) between 1 and 300)`),
  ],
);

/**
 * FR-198: every move of a document — who made it (the user, or the partner's answer), when, and from where
 * to where. A move the state machine does not allow cannot be stored (AC-19.1); `seq` keeps two writers
 * from both moving the same state.
 */
export const ecfTransitions = pgTable(
  'ecf_transitions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id),
    documentId: uuid('document_id')
      .notNull()
      .references(() => ecfDocuments.id),
    seq: integer('seq').notNull(),
    fromState: text('from_state').$type<EcfState>(),
    toState: text('to_state').$type<EcfState>().notNull(),
    actorKind: text('actor_kind').$type<'user' | 'partner'>().notNull(),
    actorUserId: uuid('actor_user_id').references(() => users.id),
    /** FR-200: the submission attempt and its key (document id and attempt). */
    attempt: integer('attempt'),
    submissionKey: text('submission_key'),
    /** The partner's tracking number for the submission, and any code and message it answered with. */
    partnerReference: text('partner_reference'),
    code: text('code'),
    message: text('message'),
    /** FR-202: the contingency rule set that allowed a contingent issue — on that move, and only there. */
    ruleSetId: uuid('rule_set_id').references(() => ruleSets.id),
    createdAt: timestamptz('created_at').notNull(),
  },
  (t) => [
    check('ecf_transitions_contingency_rule', sql`(${t.toState} = 'contingent') = (${t.ruleSetId} is not null)`),
    uniqueIndex('ecf_transitions_seq').on(t.documentId, t.seq),
    check('ecf_transitions_seq_from', sql`(${t.seq} = 1) = (${t.fromState} is null)`),
    check(
      'ecf_transitions_legal',
      sql`(${t.fromState} is null and ${t.toState} = 'draft') or (${t.fromState} = 'draft' and ${t.toState} = 'signed') or (${t.fromState} = 'signed' and ${t.toState} = 'submitted') or (${t.fromState} in ('submitted', 'contingent') and ${t.toState} in ('accepted', 'rejected')) or (${t.fromState} = 'submitted' and ${t.toState} = 'contingent')`,
    ),
    check('ecf_transitions_actor', sql`(${t.actorKind} = 'user') = (${t.actorUserId} is not null) and ${t.actorKind} in ('user', 'partner')`),
    check('ecf_transitions_submission', sql`(${t.toState} = 'submitted') = (${t.attempt} is not null and ${t.submissionKey} is not null) and (${t.attempt} is null or ${t.attempt} >= 1)`),
  ],
);

/**
 * What a person told the team about UFE: a problem, an idea, a question or praise, with the page they were on.
 * It belongs to the person, not to a space, and goes with their account when it is deleted.
 */
export const feedback = pgTable(
  'feedback',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    category: text('category').$type<FeedbackCategory>().notNull(),
    message: text('message').notNull(),
    /** The page they were on, as a path only (no query, no host). */
    page: text('page'),
    locale: text('locale').$type<Locale>().notNull(),
    /** Whether the team may write back to them about it. */
    contactAllowed: boolean('contact_allowed').notNull(),
    createdAt: timestamptz('created_at').notNull(),
  },
  (t) => [
    index('feedback_user_idx').on(t.userId, t.createdAt),
    index('feedback_created_idx').on(t.createdAt),
    check('feedback_category', sql`${t.category} in ('problem', 'idea', 'question', 'praise')`),
    check('feedback_message', sql`length(btrim(${t.message})) between 1 and 2000`),
    check('feedback_page', sql`${t.page} is null or (${t.page} ~ '^/[^?#]*$' and length(${t.page}) <= 200)`),
    check('feedback_locale', sql`${t.locale} in ('es', 'en', 'fr')`),
  ],
);
