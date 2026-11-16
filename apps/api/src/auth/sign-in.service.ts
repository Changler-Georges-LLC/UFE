import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { AppError } from '../common/errors';
import { ENV, Env } from '../config/env';
import { Database, DB } from '../db/database';
import { User, users } from '../db/schema';
import { SpacesService } from '../spaces/spaces.service';
import { hashPassword, normalizeEmail, verifyPassword } from './credentials';
import { RateLimitService } from './rate-limit.service';
import { SessionService } from './session.service';

export interface SignInMeta {
  ip: string;
  userAgent?: string;
  /** A session cookie already on the request; it is retired so sign-in always issues a fresh one. */
  presentedToken?: string;
}

export interface SignedIn {
  token: string;
  expiresAt: Date;
  user: User;
}

@Injectable()
export class SignInService {
  /** Verified against when the email is unknown, so both failures take the same time. */
  private dummyHash: Promise<string> | undefined;

  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(ENV) private readonly env: Env,
    private readonly sessions: SessionService,
    private readonly limits: RateLimitService,
    private readonly spaces: SpacesService,
  ) {}

  /** US-002 / FR-002 / AC-01.3. */
  async signIn(input: { email: string; password: string }, meta: SignInMeta): Promise<SignedIn> {
    const email = normalizeEmail(input.email);
    const windowMs = this.env.SIGN_IN_WINDOW_MINUTES * 60_000;

    // Checked before the password: once limited, even the right password is refused.
    await this.limits.assertUnder([
      { kind: 'sign_in_failure_email', key: email, max: this.env.SIGN_IN_MAX_FAILURES, windowMs },
      { kind: 'sign_in_failure_ip', key: meta.ip, max: this.env.SIGN_IN_MAX_FAILURES_PER_IP, windowMs },
    ]);

    const [user] = await this.db.select().from(users).where(eq(users.email, email));
    const ok = user
      ? await verifyPassword(user.passwordHash, input.password)
      : await verifyPassword(await this.getDummyHash(), input.password).then(() => false);

    if (!user || !ok) {
      await this.limits.record([
        { kind: 'sign_in_failure_email', key: email },
        { kind: 'sign_in_failure_ip', key: meta.ip },
      ]);
      throw new AppError(HttpStatus.UNAUTHORIZED, 'invalid_credentials', 'Email or password is incorrect.');
    }

    // Only someone who knows the password learns the account is unverified.
    if (!user.emailVerifiedAt) {
      throw new AppError(HttpStatus.FORBIDDEN, 'email_not_verified', 'Confirm your email before signing in.', {
        resend: { available: true },
      });
    }

    await this.limits.clear('sign_in_failure_email', email);
    if (meta.presentedToken) await this.sessions.revokeByToken(meta.presentedToken, 'rotated');
    // FR-004: the personal space is where a new session lands.
    const activeSpaceId = await this.spaces.personalSpaceId(user.id);
    const session = await this.sessions.create(user.id, { ...meta, activeSpaceId });
    return { ...session, user };
  }

  private getDummyHash(): Promise<string> {
    this.dummyHash ??= hashPassword('ufe-timing-equalizer-not-a-real-password');
    return this.dummyHash;
  }
}
