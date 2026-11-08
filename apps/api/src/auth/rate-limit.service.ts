import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, count, eq, gt } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { authAttempts } from '../db/schema';

export type AttemptKind =
  | 'sign_in_failure_email'
  | 'sign_in_failure_ip'
  | 'password_reset_email'
  | 'password_reset_ip'
  // US-068: confirming a deletion with the password, per person.
  | 'password_confirm';

export interface Limit {
  kind: AttemptKind;
  key: string;
  max: number;
  windowMs: number;
}

/** Counts events per key inside a sliding window, in Postgres so every API instance agrees. */
@Injectable()
export class RateLimitService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
  ) {}

  /** Refuses with 429 once any limit is reached. The refused attempt is not itself counted. */
  async assertUnder(limits: Limit[]): Promise<void> {
    for (const limit of limits) {
      const since = new Date(this.clock.now().getTime() - limit.windowMs);
      const [row] = await this.db
        .select({ n: count() })
        .from(authAttempts)
        .where(and(eq(authAttempts.kind, limit.kind), eq(authAttempts.key, limit.key), gt(authAttempts.createdAt, since)));
      if ((row?.n ?? 0) >= limit.max) {
        const retryAfterSeconds = Math.ceil(limit.windowMs / 1000);
        throw new AppError(HttpStatus.TOO_MANY_REQUESTS, 'rate_limited', 'Too many attempts. Try again later.', {
          retryAfterSeconds,
        });
      }
    }
  }

  async record(entries: { kind: AttemptKind; key: string }[]): Promise<void> {
    if (entries.length === 0) return;
    const createdAt = this.clock.now();
    await this.db.insert(authAttempts).values(entries.map((e) => ({ ...e, createdAt })));
  }

  async clear(kind: AttemptKind, key: string): Promise<void> {
    await this.db.delete(authAttempts).where(and(eq(authAttempts.kind, kind), eq(authAttempts.key, key)));
  }
}
