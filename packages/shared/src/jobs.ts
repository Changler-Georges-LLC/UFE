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
    };
