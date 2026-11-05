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
      kind: 'password-changed';
      to: string;
      locale: Locale;
      changedAt: string;
      forgotUrl: string;
    };
