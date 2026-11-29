import type { NotificationCategory } from './notifications';
import type { FeedbackCategory } from './feedback';
import type { Locale } from './locale';

/** BullMQ queue names shared by the API (producer) and the worker (consumer). */
export const QUEUES = {
  email: 'email',
  /** US-027: the daily run that tells people what is coming due. */
  reminders: 'reminders',
} as const;

/** One line of a coming-due digest. Amounts are minor units; the worker formats them. */
export interface DueItem {
  label: string;
  dueOn: string;
  amountMinor: string;
  /** `soon` is due within the next days, `today` is due today, `late` passed with nothing recorded. */
  when: 'soon' | 'today' | 'late';
}

/** US-064 / FR-126: one document in an expiry reminder. */
export interface ExpiringItem {
  /** The document, by its label or file name. */
  label: string;
  /** What it is attached to: an entry, an obligation, an asset. */
  target: string;
  expiresOn: string;
  when: 'soon' | 'today' | 'late';
}

/**
 * US-068 / FR-137: what is kept after an account is deleted, and for how long. The same list is stated
 * before the deletion (web) and after it (email), so what was promised is what is told.
 */
export const RETAINED_AFTER_DELETION = ['audit_trail', 'deletion_record', 'others_spaces'] as const;
export type RetainedItem = (typeof RETAINED_AFTER_DELETION)[number];
/** The legal retention period for what is kept, in years; then it is removed too. */
export const RETENTION_YEARS = 10;

export type EmailJob =
  | {
      kind: 'verify-email';
      to: string;
      locale: Locale;
      verifyUrl: string;
      expiresAt: string;
    }
  | {
      kind: 'already-registered';
      to: string;
      locale: Locale;
      signInUrl: string;
    }
  | {
      kind: 'password-reset';
      to: string;
      locale: Locale;
      resetUrl: string;
      expiresAt: string;
    }
  | {
      kind: 'space-invitation';
      to: string;
      locale: Locale;
      inviterEmail: string;
      spaceKind: 'household' | 'business';
      spaceName: string;
      role: 'administrator' | 'contributor' | 'viewer' | 'professional';
      acceptUrl: string;
      expiresAt: string;
    }
  | {
      kind: 'obligations-due';
      to: string;
      locale: Locale;
      /** Which space this is about, already in the reader's words ("Personal", "Hogar · Casa Peralta"). */
      spaceLabel: string;
      currency: string;
      items: DueItem[];
      totalMinor: string;
      url: string;
      preferencesUrl: string;
    }
  | {
      kind: 'documents-expiring';
      to: string;
      locale: Locale;
      spaceLabel: string;
      items: ExpiringItem[];
      url: string;
      preferencesUrl: string;
    }
  | {
      kind: 'password-changed';
      to: string;
      locale: Locale;
      changedAt: string;
      forgotUrl: string;
    }
  | {
      /** US-068: the first step is done; the deletion happens on `scheduledFor` unless cancelled. */
      kind: 'account-deletion-scheduled';
      to: string;
      locale: Locale;
      scheduledFor: string;
      cancelUrl: string;
    }
  | {
      /** US-074 / FR-156: the one reminder, at day 11 of 14 — what ends, when, and that nothing is lost. */
      kind: 'trial-ending';
      to: string;
      locale: Locale;
      plan: 'personal' | 'hogar' | 'negocio';
      spaceLabel: string;
      endsAt: string;
      url: string;
    }
  | {
      /** US-068 / AC-12.4: the account and its spaces are gone; this is what remains, and for how long. */
      kind: 'account-deleted';
      to: string;
      locale: Locale;
      deletedAt: string;
      retained: RetainedItem[];
      retentionYears: number;
    }
  | {
      /**
       * A person's feedback, to the team's inbox. Their address is shown, but replies go to them only when they
       * said they may be contacted.
       */
      kind: 'feedback-received';
      to: string;
      locale: Locale;
      fromEmail: string;
      contactAllowed: boolean;
      category: FeedbackCategory;
      message: string;
      page: string | null;
      senderLocale: Locale;
      sentAt: string;
    }
  | {
      /** US-084 / FR-171: the week's held notices, in one email — counted per space and per category. */
      kind: 'notifications-digest';
      to: string;
      locale: Locale;
      weekOf: string;
      groups: { spaceLabel: string; counts: Partial<Record<NotificationCategory, number>> }[];
      url: string;
      preferencesUrl: string;
    };
