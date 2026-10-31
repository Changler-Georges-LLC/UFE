import type { ApiResult } from './api';

export type VerifyOutcome = 'verified' | 'already' | 'expired' | 'invalid' | 'error';

/** Maps the API's answer to what the verification page shows. */
export function verifyOutcome(result: ApiResult<{ status: string }>): VerifyOutcome {
  if (result.ok) return result.data.status === 'already_verified' ? 'already' : 'verified';
  switch (result.error.code) {
    case 'verification_token_expired':
      return 'expired';
    case 'verification_token_invalid':
    case 'validation_failed':
      return 'invalid';
    default:
      return 'error';
  }
}
