import type { ApiError } from './api';

export type SignInProblem =
  | { kind: 'invalid' }
  | { kind: 'not_verified' }
  | { kind: 'rate_limited'; minutes: number }
  | { kind: 'generic' };

/** Minutes to wait, rounded up, from the API's `retryAfterSeconds`. */
export function retryMinutes(error: ApiError, fallback = 15): number {
  const details = error.details as { retryAfterSeconds?: unknown } | undefined;
  const seconds = typeof details?.retryAfterSeconds === 'number' ? details.retryAfterSeconds : fallback * 60;
  return Math.max(1, Math.ceil(seconds / 60));
}

export function signInProblem(error: ApiError): SignInProblem {
  switch (error.code) {
    case 'invalid_credentials':
    case 'validation_failed':
      return { kind: 'invalid' };
    case 'email_not_verified':
      return { kind: 'not_verified' };
    case 'rate_limited':
      return { kind: 'rate_limited', minutes: retryMinutes(error) };
    default:
      return { kind: 'generic' };
  }
}

export type ResetOutcome = 'done' | 'expired' | 'invalid' | 'error';

export function resetOutcome(error: ApiError | null): ResetOutcome {
  if (!error) return 'done';
  switch (error.code) {
    case 'reset_token_expired':
      return 'expired';
    case 'reset_token_invalid':
      return 'invalid';
    default:
      return 'error';
  }
}
