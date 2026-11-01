import type { Locale } from './locale';

/** BullMQ queue names shared by the API (producer) and the worker (consumer). */
export const QUEUES = {
  email: 'email',
} as const;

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
      kind: 'password-changed';
      to: string;
      locale: Locale;
      changedAt: string;
      forgotUrl: string;
    };
