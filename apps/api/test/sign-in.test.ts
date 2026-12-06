import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hashToken, verifyPassword } from '../src/auth/credentials';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { sessions, users } from '../src/db/schema';
import { createTestApp, TestApp } from './test-app';

const EMAIL = 'maria@example.com';
const PASSWORD = 'clave-segura-2026';
const NEW_PASSWORD = 'otra-clave-nueva-2026';
const MINUTE = 60_000;
const DAY = 86_400_000;

let t: TestApp;

beforeEach(async () => {
  t = await createTestApp();
});
afterEach(async () => {
  await t.close();
});

type Opts = { cookie?: string; ip?: string; origin?: string };

function request(method: 'GET' | 'POST' | 'DELETE', url: string, payload?: unknown, opts: Opts = {}) {
  return t.app.inject({
    method,
    url,
    ...(payload === undefined ? {} : { payload: payload as object }),
    ...(opts.ip ? { remoteAddress: opts.ip } : {}),
    headers: {
      ...(opts.cookie ? { cookie: `${SESSION_COOKIE}=${opts.cookie}` } : {}),
      ...(opts.origin ? { origin: opts.origin } : {}),
    },
  });
}

function sessionCookie(res: Awaited<ReturnType<typeof request>>) {
  return res.cookies.find((c) => c.name === SESSION_COOKIE);
}

function lastLink(kind: 'verify-email' | 'password-reset'): string {
  const job = [...t.mail.jobs].reverse().find((j) => j.kind === kind);
  if (!job) throw new Error(`no ${kind} email`);
  const url = job.kind === 'verify-email' ? job.verifyUrl : job.kind === 'password-reset' ? job.resetUrl : '';
  return new URL(url).searchParams.get('token')!;
}

async function registerVerified(email = EMAIL, password = PASSWORD) {
  await request('POST', '/v1/auth/register', { email, password });
  await request('POST', '/v1/auth/verify', { token: lastLink('verify-email') });
}

function signIn(email = EMAIL, password = PASSWORD, opts: Opts = {}) {
  return request('POST', '/v1/auth/session', { email, password }, opts);
}

async function signedIn(): Promise<string> {
  const res = await signIn();
  const cookie = sessionCookie(res);
  if (!cookie) throw new Error(`sign-in failed: ${res.body}`);
  return cookie.value;
}

describe('US-002 sign in', () => {
  beforeEach(() => registerVerified());

  it('FR-002: issues an httpOnly, secure, same-site session cookie with a fixed expiry', async () => {
    const res = await signIn();

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ user: { id: expect.any(String), email: EMAIL, locale: 'es' } });
    const cookie = sessionCookie(res);
    expect(cookie).toMatchObject({ httpOnly: true, secure: true, sameSite: 'Lax', path: '/' });
    expect(cookie!.expires!.getTime()).toBe(Math.floor((t.clock.now().getTime() + 30 * DAY) / 1000) * 1000);

    const [row] = await t.db.select().from(sessions);
    expect(row?.tokenHash).toBe(hashToken(cookie!.value));
    expect(row?.tokenHash).not.toBe(cookie!.value);
  });

  it('the session identifies the user on later requests', async () => {
    const cookie = await signedIn();
    const res = await request('GET', '/v1/auth/session', undefined, { cookie });
    expect(res.statusCode).toBe(200);
    expect(res.json().user.email).toBe(EMAIL);
  });

  it('every route is closed to anonymous callers unless marked public', async () => {
    const res = await request('GET', '/v1/auth/session');
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe('unauthenticated');
  });

  it('a wrong password and an unknown email get the same answer', async () => {
    const wrong = await signIn(EMAIL, 'no-es-la-clave');
    const unknown = await signIn('nadie@example.com', PASSWORD);
    expect(wrong.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(wrong.json()).toEqual(unknown.json());
    expect(wrong.json().error.code).toBe('invalid_credentials');
    expect(sessionCookie(wrong)).toBeUndefined();
  });

  it('FR-001: an unverified account cannot sign in', async () => {
    await request('POST', '/v1/auth/register', { email: 'nuevo@example.com', password: PASSWORD });
    const res = await signIn('nuevo@example.com');
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('email_not_verified');
    expect(sessionCookie(res)).toBeUndefined();
  });

  it('signing in again retires the session cookie it was sent with', async () => {
    const old = await signedIn();
    const res = await signIn(EMAIL, PASSWORD, { cookie: old });
    const fresh = sessionCookie(res)!.value;

    expect(fresh).not.toBe(old);
    expect((await request('GET', '/v1/auth/session', undefined, { cookie: old })).statusCode).toBe(401);
    expect((await request('GET', '/v1/auth/session', undefined, { cookie: fresh })).statusCode).toBe(200);
    const [retired] = await t.db.select().from(sessions).where(eq(sessions.tokenHash, hashToken(old)));
    expect(retired?.revokedReason).toBe('rotated');
  });

  it('a session ends at its fixed expiry, however active it was', async () => {
    const cookie = await signedIn();
    t.clock.advance(29 * DAY);
    expect((await request('GET', '/v1/auth/session', undefined, { cookie })).statusCode).toBe(200);
    t.clock.advance(1 * DAY);
    expect((await request('GET', '/v1/auth/session', undefined, { cookie })).statusCode).toBe(401);
  });

  it('signing out ends this session and clears the cookie', async () => {
    const cookie = await signedIn();
    const res = await request('DELETE', '/v1/auth/session', undefined, { cookie });

    expect(res.statusCode).toBe(204);
    expect(sessionCookie(res)?.value).toBe('');
    expect((await request('GET', '/v1/auth/session', undefined, { cookie })).statusCode).toBe(401);
  });

  it('FR-002: sign-out-everywhere ends every session of the account', async () => {
    const phone = await signedIn();
    const laptop = await signedIn();

    const res = await request('POST', '/v1/auth/sessions/revoke-all', undefined, { cookie: laptop });

    expect(res.statusCode).toBe(204);
    for (const cookie of [phone, laptop]) {
      expect((await request('GET', '/v1/auth/session', undefined, { cookie })).statusCode).toBe(401);
    }
  });

  it('a request from another site is refused before anything happens', async () => {
    const cookie = await signedIn();
    const res = await request('POST', '/v1/auth/sessions/revoke-all', undefined, {
      cookie,
      origin: 'https://evil.example',
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('origin_not_allowed');
    expect((await request('GET', '/v1/auth/session', undefined, { cookie })).statusCode).toBe(200);

    const same = await request('POST', '/v1/auth/sessions/revoke-all', undefined, {
      cookie,
      origin: 'https://app.ufe.test',
    });
    expect(same.statusCode).toBe(204);
  });

  it('a request from an alias of the web app (e.g. its old address) passes; another site still does not', async () => {
    await t.close();
    t = await createTestApp({ WEB_ALIASES: ['https://old.ufe.test'] });
    await registerVerified();
    const cookie = await signedIn();
    const res = await request('POST', '/v1/auth/sessions/revoke-all', undefined, { cookie, origin: 'https://old.ufe.test' });
    expect(res.statusCode).toBe(204);
    const other = await request('POST', '/v1/auth/sessions/revoke-all', undefined, { cookie: await signedIn(), origin: 'https://evil.example' });
    expect(other.statusCode).toBe(403);
  });
});

describe('AC-01.3 sign-in rate limiting', () => {
  beforeEach(() => registerVerified());

  async function fail(times: number, email = EMAIL, ip?: string) {
    for (let i = 0; i < times; i++) await signIn(email, 'no-es-la-clave', { ip });
  }

  it('after five failures in the window, the next attempt is refused even with the right password', async () => {
    await fail(5);
    const res = await signIn();

    expect(res.statusCode).toBe(429);
    expect(res.json().error).toMatchObject({ code: 'rate_limited', details: { retryAfterSeconds: 900 } });
    expect(sessionCookie(res)).toBeUndefined();
  });

  it('four failures are not enough to lock the account', async () => {
    await fail(4);
    expect((await signIn()).statusCode).toBe(200);
  });

  it('the limit lifts once the window has passed', async () => {
    await fail(5);
    t.clock.advance(15 * MINUTE);
    expect((await signIn()).statusCode).toBe(200);
  });

  it('applies to unknown emails too, so a 429 reveals nothing', async () => {
    await fail(5, 'nadie@example.com');
    expect((await signIn('nadie@example.com')).statusCode).toBe(429);
  });

  it('a successful sign-in resets the count for that email', async () => {
    await fail(4);
    expect((await signIn()).statusCode).toBe(200);
    await fail(4);
    expect((await signIn()).statusCode).toBe(200);
  });

  it('limits one address trying many accounts', async () => {
    for (let i = 0; i < 20; i++) await signIn(`persona${i}@example.com`, 'x', { ip: '203.0.113.9' });
    expect((await signIn(EMAIL, PASSWORD, { ip: '203.0.113.9' })).statusCode).toBe(429);
    expect((await signIn(EMAIL, PASSWORD, { ip: '198.51.100.4' })).statusCode).toBe(200);
  });
});

describe('US-002 recover access (FR-003)', () => {
  beforeEach(() => registerVerified());

  const forgot = (email = EMAIL, ip?: string) => request('POST', '/v1/auth/password/forgot', { email }, { ip });
  const reset = (token: string, password = NEW_PASSWORD) =>
    request('POST', '/v1/auth/password/reset', { token, password });

  it('sends a single-use reset link that expires in an hour', async () => {
    const res = await forgot();
    expect(res.statusCode).toBe(202);
    const job = t.mail.jobs.at(-1);
    expect(job).toMatchObject({ kind: 'password-reset', to: EMAIL });
    expect(job?.kind === 'password-reset' && job.resetUrl).toMatch(/^https:\/\/app\.ufe\.test\/restablecer\?token=/);
    expect(job?.kind === 'password-reset' && new Date(job.expiresAt).getTime()).toBe(t.clock.now().getTime() + 60 * MINUTE);
  });

  it('answers the same for an unknown email and sends nothing', async () => {
    const before = t.mail.jobs.length;
    const res = await forgot('nadie@example.com');
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ status: 'reset_requested' });
    expect(t.mail.jobs).toHaveLength(before);
  });

  it('sets the new password, signs out everywhere and tells the owner', async () => {
    const session = await signedIn();
    await forgot();

    const res = await reset(lastLink('password-reset'));

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'password_reset' });
    expect((await request('GET', '/v1/auth/session', undefined, { cookie: session })).statusCode).toBe(401);
    expect((await signIn(EMAIL, PASSWORD)).statusCode).toBe(401);
    expect((await signIn(EMAIL, NEW_PASSWORD)).statusCode).toBe(200);
    expect(t.mail.jobs.some((j) => j.kind === 'password-changed' && j.to === EMAIL)).toBe(true);
  });

  it('a reset link works only once', async () => {
    await forgot();
    const token = lastLink('password-reset');
    await reset(token);
    const again = await reset(token, 'una-tercera-clave-2026');
    expect(again.statusCode).toBe(400);
    expect(again.json().error.code).toBe('reset_token_invalid');
  });

  it('an expired link changes nothing', async () => {
    await forgot();
    const token = lastLink('password-reset');
    t.clock.advance(60 * MINUTE);

    const res = await reset(token);

    expect(res.statusCode).toBe(410);
    expect(res.json().error.code).toBe('reset_token_expired');
    const [user] = await t.db.select().from(users);
    expect(await verifyPassword(user!.passwordHash, PASSWORD)).toBe(true);
  });

  it('refuses a weak new password', async () => {
    await forgot();
    const res = await reset(lastLink('password-reset'), 'corta');
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('validation_failed');
  });

  it('is rate limited per email', async () => {
    for (let i = 0; i < 3; i++) expect((await forgot()).statusCode).toBe(202);
    const res = await forgot();
    expect(res.statusCode).toBe(429);
    expect(t.mail.jobs.filter((j) => j.kind === 'password-reset')).toHaveLength(3);
  });

  it('is rate limited per IP', async () => {
    for (let i = 0; i < 10; i++) await forgot(`persona${i}@example.com`, '203.0.113.9');
    expect((await forgot(EMAIL, '203.0.113.9')).statusCode).toBe(429);
    expect((await forgot(EMAIL, '198.51.100.4')).statusCode).toBe(202);
  });

  it('a successful reset lifts a sign-in lockout', async () => {
    for (let i = 0; i < 5; i++) await signIn(EMAIL, 'no-es-la-clave');
    await forgot();
    await reset(lastLink('password-reset'));
    expect((await signIn(EMAIL, NEW_PASSWORD)).statusCode).toBe(200);
  });

  it('using a reset link also confirms an unverified email', async () => {
    await request('POST', '/v1/auth/register', { email: 'nuevo@example.com', password: PASSWORD });
    await forgot('nuevo@example.com');
    await reset(lastLink('password-reset'));
    expect((await signIn('nuevo@example.com', NEW_PASSWORD)).statusCode).toBe(200);
  });
});
