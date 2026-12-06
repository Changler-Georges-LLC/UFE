import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { DEFAULT_LOCALE, isLocale, Locale } from '@ufe/shared';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { ENV, Env } from '../config/env';
import { Database, DB } from '../db/database';
import { emailVerificationTokens, User, users } from '../db/schema';
import { Mailer } from '../mail/mailer';
import { SpacesService } from '../spaces/spaces.service';
import { generateToken, hashPassword, hashToken, normalizeEmail } from './credentials';

/** A new link is not sent more often than this, however many times it is requested. */
export const RESEND_COOLDOWN_MS = 60_000;

export type VerifyResult = { status: 'verified' } | { status: 'already_verified' };

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

@Injectable()
export class RegistrationService {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(ENV) private readonly env: Env,
    private readonly clock: Clock,
    private readonly mail: Mailer,
    private readonly spaces: SpacesService,
  ) {}

  /**
   * US-001 / FR-001. Creates an unverified account and queues the verification email.
   * The response never reveals whether the email was already registered: an existing
   * account receives an email instead of an error.
   */
  async register(input: { email: string; password: string; locale?: Locale }): Promise<void> {
    const email = normalizeEmail(input.email);
    const locale = input.locale ?? DEFAULT_LOCALE;
    const passwordHash = await hashPassword(input.password);

    const now = this.clock.now();

    const created = await this.db.transaction(async (tx) => {
      // The signup moment comes from the injected clock, never the database's now(): the conversion
      // report (FR-159) groups users by the month of created_at.
      const [user] = await tx
        .insert(users)
        .values({ email, passwordHash, locale, createdAt: now, updatedAt: now })
        .onConflictDoNothing({ target: users.email })
        .returning();
      if (!user) return null;
      // FR-004 / US-003: the personal space is born with the account. It is unreachable until
      // the email is verified, because nothing reaches a space without a verified session (AC-01.1).
      await this.spaces.createPersonalSpace(tx, user.id, now);
      return { user, token: await this.issueToken(tx, user.id) };
    });

    if (created) {
      await this.sendVerification(created.user, created.token);
      return;
    }

    const existing = await this.findByEmail(email);
    if (!existing) return;
    if (existing.emailVerifiedAt) {
      await this.mail.send({
        kind: 'already-registered',
        to: existing.email,
        locale: this.localeOf(existing),
        signInUrl: `${this.env.WEB_URL}/entrar`,
      });
    } else {
      await this.resendFor(existing);
    }
  }

  /** AC-01.2: an expired token verifies nothing and the caller is offered a resend. */
  async verify(token: string): Promise<VerifyResult> {
    const now = this.clock.now();

    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .select({ token: emailVerificationTokens, user: users })
        .from(emailVerificationTokens)
        .innerJoin(users, eq(users.id, emailVerificationTokens.userId))
        .where(eq(emailVerificationTokens.tokenHash, hashToken(token)))
        .for('update');

      if (!row) {
        throw new AppError(
          HttpStatus.BAD_REQUEST,
          'verification_token_invalid',
          'This verification link is not valid.',
        );
      }
      if (row.user.emailVerifiedAt) return { status: 'already_verified' } as const;
      if (row.token.usedAt) {
        throw new AppError(
          HttpStatus.BAD_REQUEST,
          'verification_token_invalid',
          'This verification link is not valid.',
        );
      }
      if (row.token.expiresAt.getTime() <= now.getTime()) {
        throw new AppError(
          HttpStatus.GONE,
          'verification_token_expired',
          'This verification link has expired.',
          { resend: { available: true } },
        );
      }

      await tx
        .update(users)
        .set({ emailVerifiedAt: now, updatedAt: now })
        .where(eq(users.id, row.user.id));
      // Every outstanding link for the account dies with the first one used.
      await tx
        .update(emailVerificationTokens)
        .set({ usedAt: now })
        .where(and(eq(emailVerificationTokens.userId, row.user.id), isNull(emailVerificationTokens.usedAt)));

      return { status: 'verified' } as const;
    });
  }

  /** Always succeeds from the caller's point of view, so it cannot be used to probe accounts. */
  async resend(input: { email: string } | { token: string }): Promise<void> {
    let user: User | undefined;
    if ('email' in input) {
      user = await this.findByEmail(normalizeEmail(input.email));
    } else {
      const [row] = await this.db
        .select({ user: users })
        .from(emailVerificationTokens)
        .innerJoin(users, eq(users.id, emailVerificationTokens.userId))
        .where(eq(emailVerificationTokens.tokenHash, hashToken(input.token)));
      user = row?.user;
    }
    if (!user || user.emailVerifiedAt) return;
    await this.resendFor(user);
  }

  private async resendFor(user: User): Promise<void> {
    const [latest] = await this.db
      .select({ createdAt: emailVerificationTokens.createdAt })
      .from(emailVerificationTokens)
      .where(eq(emailVerificationTokens.userId, user.id))
      .orderBy(desc(emailVerificationTokens.createdAt))
      .limit(1);
    if (latest && this.clock.now().getTime() - latest.createdAt.getTime() < RESEND_COOLDOWN_MS) return;

    const token = await this.db.transaction((tx) => this.issueToken(tx, user.id));
    await this.sendVerification(user, token);
  }

  private async issueToken(tx: Tx, userId: string): Promise<{ raw: string; expiresAt: Date }> {
    const now = this.clock.now();
    const raw = generateToken();
    const expiresAt = new Date(now.getTime() + this.env.EMAIL_VERIFICATION_TTL_HOURS * 3_600_000);
    await tx
      .insert(emailVerificationTokens)
      .values({ userId, tokenHash: hashToken(raw), expiresAt, createdAt: now });
    return { raw, expiresAt };
  }

  private async sendVerification(user: User, token: { raw: string; expiresAt: Date }): Promise<void> {
    await this.mail.send({
      kind: 'verify-email',
      to: user.email,
      locale: this.localeOf(user),
      verifyUrl: `${this.env.WEB_URL}/verificar?token=${encodeURIComponent(token.raw)}`,
      expiresAt: token.expiresAt.toISOString(),
    });
  }

  private async findByEmail(email: string): Promise<User | undefined> {
    const [user] = await this.db.select().from(users).where(eq(users.email, email));
    return user;
  }

  private localeOf(user: User): Locale {
    return isLocale(user.locale) ? user.locale : DEFAULT_LOCALE;
  }
}
