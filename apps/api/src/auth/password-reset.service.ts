import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { DEFAULT_LOCALE, isLocale } from '@ufe/shared';
import { and, eq, isNull } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { ENV, Env } from '../config/env';
import { Database, DB } from '../db/database';
import { passwordResetTokens, User, users } from '../db/schema';
import { MailQueue } from '../mail/mail-queue';
import { generateToken, hashPassword, hashToken, normalizeEmail, verifyPassword } from './credentials';
import { RateLimitService } from './rate-limit.service';
import { SessionService } from './session.service';

const invalidToken = () =>
  new AppError(HttpStatus.BAD_REQUEST, 'reset_token_invalid', 'This reset link is not valid.');

@Injectable()
export class PasswordResetService {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(ENV) private readonly env: Env,
    private readonly clock: Clock,
    private readonly mail: MailQueue,
    private readonly sessions: SessionService,
    private readonly limits: RateLimitService,
  ) {}

  /**
   * FR-003. Rate limited per email and per IP. The answer is the same whether or not the
   * account exists; the limits apply to any email, so a 429 reveals nothing either.
   */
  async request(rawEmail: string, ip: string): Promise<void> {
    const email = normalizeEmail(rawEmail);
    const windowMs = this.env.PASSWORD_RESET_WINDOW_MINUTES * 60_000;
    await this.limits.assertUnder([
      { kind: 'password_reset_email', key: email, max: this.env.PASSWORD_RESET_MAX_PER_EMAIL, windowMs },
      { kind: 'password_reset_ip', key: ip, max: this.env.PASSWORD_RESET_MAX_PER_IP, windowMs },
    ]);
    await this.limits.record([
      { kind: 'password_reset_email', key: email },
      { kind: 'password_reset_ip', key: ip },
    ]);

    const [user] = await this.db.select().from(users).where(eq(users.email, email));
    if (!user) return;

    const now = this.clock.now();
    const token = generateToken();
    const expiresAt = new Date(now.getTime() + this.env.PASSWORD_RESET_TTL_MINUTES * 60_000);
    await this.db
      .insert(passwordResetTokens)
      .values({ userId: user.id, tokenHash: hashToken(token), expiresAt, createdAt: now });

    await this.mail.enqueue({
      kind: 'password-reset',
      to: user.email,
      locale: localeOf(user),
      resetUrl: `${this.env.WEB_URL}/restablecer?token=${encodeURIComponent(token)}`,
      expiresAt: expiresAt.toISOString(),
    });
  }

  /**
   * Sets the new password, retires every reset link and signs the account out everywhere.
   * Using the link proves control of the inbox, so an unverified account becomes verified.
   */
  async reset(token: string, newPassword: string): Promise<void> {
    const now = this.clock.now();
    const passwordHash = await hashPassword(newPassword);

    const user = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .select({ token: passwordResetTokens, user: users })
        .from(passwordResetTokens)
        .innerJoin(users, eq(users.id, passwordResetTokens.userId))
        .where(eq(passwordResetTokens.tokenHash, hashToken(token)))
        .for('update');

      if (!row || row.token.usedAt) throw invalidToken();
      if (row.token.expiresAt.getTime() <= now.getTime()) {
        throw new AppError(HttpStatus.GONE, 'reset_token_expired', 'This reset link has expired.', {
          requestNew: { available: true },
        });
      }

      await tx
        .update(users)
        .set({ passwordHash, emailVerifiedAt: row.user.emailVerifiedAt ?? now, updatedAt: now })
        .where(eq(users.id, row.user.id));
      await tx
        .update(passwordResetTokens)
        .set({ usedAt: now })
        .where(and(eq(passwordResetTokens.userId, row.user.id), isNull(passwordResetTokens.usedAt)));
      await this.sessions.revokeAllForUser(row.user.id, 'password_reset', tx);
      return row.user;
    });

    await this.limits.clear('sign_in_failure_email', user.email);
    await this.mail.enqueue({
      kind: 'password-changed',
      to: user.email,
      locale: localeOf(user),
      changedAt: now.toISOString(),
      forgotUrl: `${this.env.WEB_URL}/recuperar`,
    });
  }

  /**
   * US-070 / FR-140: change the password while signed in. The current one proves it is you (and is
   * rate-limited like any password check); every other device is signed out; you are told by email.
   */
  async change(user: User, sessionId: string, currentPassword: string, newPassword: string): Promise<void> {
    const windowMs = 15 * 60_000;
    await this.limits.assertUnder([{ kind: 'password_confirm', key: user.id, max: 5, windowMs }]);
    if (!(await verifyPassword(user.passwordHash, currentPassword))) {
      await this.limits.record([{ kind: 'password_confirm', key: user.id }]);
      throw new AppError(HttpStatus.FORBIDDEN, 'wrong_password', 'That is not your current password.');
    }
    await this.limits.clear('password_confirm', user.id);
    if (await verifyPassword(user.passwordHash, newPassword)) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'same_password', 'The new password is the one you already have.');
    }
    const now = this.clock.now();
    const passwordHash = await hashPassword(newPassword);
    await this.db.transaction(async (tx) => {
      await tx.update(users).set({ passwordHash, updatedAt: now }).where(eq(users.id, user.id));
      await this.sessions.revokeOthers(user.id, sessionId, 'password_reset', tx);
    });
    await this.mail.enqueue({
      kind: 'password-changed',
      to: user.email,
      locale: localeOf(user),
      changedAt: now.toISOString(),
      forgotUrl: `${this.env.WEB_URL}/recuperar`,
    });
  }
}

function localeOf(user: User) {
  return isLocale(user.locale) ? user.locale : DEFAULT_LOCALE;
}
