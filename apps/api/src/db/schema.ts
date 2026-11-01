import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/** FR-001: one account per normalized email; unusable until the email is verified. */
export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    email: text('email').notNull(),
    passwordHash: text('password_hash').notNull(),
    locale: text('locale').notNull().default('es'),
    emailVerifiedAt: timestamptz('email_verified_at'),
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
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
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
  },
  (t) => [
    uniqueIndex('memberships_space_user_key').on(t.spaceId, t.userId),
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
  },
  (t) => [
    uniqueIndex('invitations_token_hash_key').on(t.tokenHash),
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
      sql`${t.kind} in ('sign_in_failure_email', 'sign_in_failure_ip', 'password_reset_email', 'password_reset_ip')`,
    ),
  ],
);

export type User = typeof users.$inferSelect;
export type EmailVerificationToken = typeof emailVerificationTokens.$inferSelect;
export type Session = typeof sessions.$inferSelect;
export type PasswordResetToken = typeof passwordResetTokens.$inferSelect;
export type Space = typeof spaces.$inferSelect;
export type Membership = typeof memberships.$inferSelect;
export type Invitation = typeof invitations.$inferSelect;
