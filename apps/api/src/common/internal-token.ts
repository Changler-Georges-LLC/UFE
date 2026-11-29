import { HttpStatus } from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import { AppError } from './errors';

/** Routes the daily cron or an operator calls with the shared token; without one configured, they do not exist. */
export function assertInternalToken(expected: string | undefined, token: string | undefined): void {
  if (!expected) throw new AppError(HttpStatus.NOT_FOUND, 'not_found', 'Not found.');
  const a = Buffer.from(token ?? '');
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) throw new AppError(HttpStatus.UNAUTHORIZED, 'unauthenticated', 'Missing or wrong internal token.');
}
