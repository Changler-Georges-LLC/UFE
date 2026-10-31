import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { emailVerificationTokens, users } from '../src/db/schema';
import { RESEND_COOLDOWN_MS } from '../src/auth/registration.service';
import { createTestApp, TestApp } from './test-app';

const PASSWORD = 'clave-segura-2026';
const HOUR = 3_600_000;

let t: TestApp;

beforeEach(async () => {
  t = await createTestApp();
});
afterEach(async () => {
  await t.close();
});

function post(url: string, payload: unknown) {
  return t.app.inject({ method: 'POST', url, payload: payload as object });
}

function register(email = 'maria@example.com', extra: Record<string, unknown> = {}) {
  return post('/v1/auth/register', { email, password: PASSWORD, ...extra });
}

/** The raw token only ever exists in the queued email. */
function tokenFromLastEmail(): string {
  const job = t.mail.jobs.at(-1);
  if (job?.kind !== 'verify-email') throw new Error(`expected a verify-email job, got ${job?.kind}`);
  const token = new URL(job.verifyUrl).searchParams.get('token');
  if (!token) throw new Error('no token in link');
  return token;
}

async function allUsers() {
  return t.db.select().from(users);
}

describe('US-001 register with email and password', () => {
  it('AC-01.1: queues a verification email and leaves the account unverified', async () => {
    const res = await register();

    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ status: 'verification_pending' });

    const [user, ...rest] = await allUsers();
    expect(rest).toHaveLength(0);
    expect(user?.email).toBe('maria@example.com');
    expect(user?.emailVerifiedAt).toBeNull();

    expect(t.mail.jobs).toHaveLength(1);
    const job = t.mail.jobs[0]!;
    expect(job).toMatchObject({ kind: 'verify-email', to: 'maria@example.com', locale: 'es' });
    expect(job.kind === 'verify-email' && job.verifyUrl).toMatch(/^https:\/\/app\.ufe\.test\/verificar\?token=/);
  });

  it('stores an Argon2id hash, never the password', async () => {
    await register();
    const [user] = await allUsers();
    expect(user?.passwordHash.startsWith('$argon2id$')).toBe(true);
    expect(user?.passwordHash).not.toContain(PASSWORD);
  });

  it('stores only a hash of the verification token', async () => {
    await register();
    const token = tokenFromLastEmail();
    const rows = await t.db.select().from(emailVerificationTokens);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.tokenHash).not.toBe(token);
    expect(rows[0]?.expiresAt.getTime()).toBe(t.clock.now().getTime() + 24 * HOUR);
  });

  it('FR-001: normalizes the email before storing and comparing it', async () => {
    await register('  Maria.Perez@Example.COM ');
    const [user] = await allUsers();
    expect(user?.email).toBe('maria.perez@example.com');

    const again = await register('maria.perez@EXAMPLE.com');
    expect(again.statusCode).toBe(202);
    expect(await allUsers()).toHaveLength(1);
  });

  it('the database itself refuses a non-normalized email', async () => {
    await expect(
      t.db.execute(sql`insert into users (email, password_hash) values ('Maria@Example.com', 'x')`),
    ).rejects.toThrow();
  });

  it('keeps the chosen language for the email', async () => {
    await register('jean@example.com', { locale: 'fr' });
    expect(t.mail.jobs[0]).toMatchObject({ locale: 'fr' });
  });

  it('answers a duplicate registration exactly like a new one, without revealing the account', async () => {
    const first = await register();
    t.clock.advance(RESEND_COOLDOWN_MS);
    const second = await register();

    expect(second.statusCode).toBe(first.statusCode);
    expect(second.json()).toEqual(first.json());
    expect(await allUsers()).toHaveLength(1);
    // Still unverified, so the owner simply gets a fresh link.
    expect(t.mail.jobs.map((j) => j.kind)).toEqual(['verify-email', 'verify-email']);
  });

  it('tells an already-verified owner by email, not in the response', async () => {
    await register();
    await post('/v1/auth/verify', { token: tokenFromLastEmail() });

    const res = await register();
    expect(res.statusCode).toBe(202);
    expect(t.mail.jobs.at(-1)).toMatchObject({ kind: 'already-registered', to: 'maria@example.com' });
  });

  it.each([
    ['an invalid email', { email: 'not-an-email', password: PASSWORD }],
    ['a short password', { email: 'maria@example.com', password: 'corta' }],
    ['a blank password', { email: 'maria@example.com', password: ' '.repeat(12) }],
    ['an unknown language', { email: 'maria@example.com', password: PASSWORD, locale: 'de' }],
  ])('refuses %s with a typed error and writes nothing', async (_label, payload) => {
    const res = await post('/v1/auth/register', payload);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('validation_failed');
    for (const issue of res.json().error.details) {
      expect(Object.keys(issue).sort()).toEqual(['code', 'message', 'path']);
    }
    expect(await allUsers()).toHaveLength(0);
    expect(t.mail.jobs).toHaveLength(0);
  });
});

describe('US-001 email verification', () => {
  it('verifies the account with a valid link', async () => {
    await register();
    const res = await post('/v1/auth/verify', { token: tokenFromLastEmail() });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'verified' });
    const [user] = await allUsers();
    expect(user?.emailVerifiedAt).toEqual(t.clock.now());
  });

  it('a used link reports the account as already verified', async () => {
    await register();
    const token = tokenFromLastEmail();
    await post('/v1/auth/verify', { token });
    const res = await post('/v1/auth/verify', { token });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'already_verified' });
  });

  it('AC-01.2: an expired link verifies nothing and offers a resend', async () => {
    await register();
    const token = tokenFromLastEmail();
    t.clock.advance(24 * HOUR);

    const res = await post('/v1/auth/verify', { token });

    expect(res.statusCode).toBe(410);
    expect(res.json()).toEqual({
      error: {
        code: 'verification_token_expired',
        message: 'This verification link has expired.',
        details: { resend: { available: true } },
      },
    });
    const [user] = await allUsers();
    expect(user?.emailVerifiedAt).toBeNull();
    const [row] = await t.db.select().from(emailVerificationTokens);
    expect(row?.usedAt).toBeNull();
  });

  it('AC-01.2: the resend offered from an expired link sends a new link that works', async () => {
    await register();
    const expired = tokenFromLastEmail();
    t.clock.advance(25 * HOUR);

    const resend = await post('/v1/auth/verification/resend', { token: expired });
    expect(resend.statusCode).toBe(202);
    expect(t.mail.jobs).toHaveLength(2);

    const fresh = tokenFromLastEmail();
    expect(fresh).not.toBe(expired);
    const res = await post('/v1/auth/verify', { token: fresh });
    expect(res.json()).toEqual({ status: 'verified' });
  });

  it('using one link retires every other outstanding link', async () => {
    await register();
    const first = tokenFromLastEmail();
    t.clock.advance(RESEND_COOLDOWN_MS);
    await post('/v1/auth/verification/resend', { email: 'maria@example.com' });
    const second = tokenFromLastEmail();

    await post('/v1/auth/verify', { token: second });

    const rows = await t.db.select().from(emailVerificationTokens);
    expect(rows.every((r) => r.usedAt !== null)).toBe(true);
    const reuse = await post('/v1/auth/verify', { token: first });
    expect(reuse.json()).toEqual({ status: 'already_verified' });
  });

  it('refuses an unknown link with a typed error', async () => {
    const res = await post('/v1/auth/verify', { token: 'x'.repeat(43) });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('verification_token_invalid');
  });
});

describe('US-001 resend', () => {
  it('answers the same for an unknown email and sends nothing', async () => {
    const res = await post('/v1/auth/verification/resend', { email: 'nadie@example.com' });
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ status: 'verification_pending' });
    expect(t.mail.jobs).toHaveLength(0);
  });

  it('sends nothing to an account that is already verified', async () => {
    await register();
    await post('/v1/auth/verify', { token: tokenFromLastEmail() });
    t.clock.advance(RESEND_COOLDOWN_MS);
    await post('/v1/auth/verification/resend', { email: 'maria@example.com' });
    expect(t.mail.jobs).toHaveLength(1);
  });

  it('does not send a second link within the cooldown', async () => {
    await register();
    await post('/v1/auth/verification/resend', { email: 'maria@example.com' });
    expect(t.mail.jobs).toHaveLength(1);

    t.clock.advance(RESEND_COOLDOWN_MS);
    await post('/v1/auth/verification/resend', { email: 'MARIA@example.com' });
    expect(t.mail.jobs).toHaveLength(2);
  });

  it('requires exactly one of email or token', async () => {
    const res = await post('/v1/auth/verification/resend', {});
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('validation_failed');
  });
});

describe('typed errors', () => {
  it('an unknown route returns the typed error shape', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/v1/nope' });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('not_found');
  });

  it('a verified user row is linked to its tokens', async () => {
    await register();
    const [user] = await allUsers();
    const rows = await t.db
      .select()
      .from(emailVerificationTokens)
      .where(eq(emailVerificationTokens.userId, user!.id));
    expect(rows).toHaveLength(1);
  });
});
