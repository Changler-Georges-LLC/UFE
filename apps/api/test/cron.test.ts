import { afterEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { loadEnv } from '../src/config/env';
import { DailyReminderRun } from '../src/reminders/daily-run';
import { createTestApp, TestApp } from './test-app';

const PASSWORD = 'clave-segura-2026';
const TOKEN = 'cron-test-secret-0123456789';

let t: TestApp | undefined;

afterEach(async () => {
  await t?.close();
  t = undefined;
});

const daily = (authorization?: string) =>
  t!.app.inject({ method: 'GET', url: '/v1/internal/cron/daily', headers: authorization ? { authorization } : {} });

async function billDueTomorrow(): Promise<void> {
  const email = 'marta@example.com';
  const request = (method: 'GET' | 'POST', url: string, payload?: object, headers: Record<string, string> = {}) =>
    t!.app.inject({ method, url, ...(payload ? { payload } : {}), headers });
  await request('POST', '/v1/auth/register', { email, password: PASSWORD });
  const job = t!.mail.jobs.find((j) => j.kind === 'verify-email');
  if (job?.kind !== 'verify-email') throw new Error('no verification email');
  await request('POST', '/v1/auth/verify', { token: new URL(job.verifyUrl).searchParams.get('token') });
  const signIn = await request('POST', '/v1/auth/session', { email, password: PASSWORD });
  const cookie = `${SESSION_COOKIE}=${signIn.cookies.find((c) => c.name === SESSION_COOKIE)!.value}`;
  const space: string = (await request('GET', '/v1/auth/session', undefined, { cookie })).json().activeSpaceId;
  // The test clock reads 2026-11-14.
  const res = await request(
    'POST',
    `/v1/spaces/${space}/obligations`,
    { kind: 'one_off', payee: 'Edesur', amountMinor: '250000', startsOn: '2026-11-15' },
    { cookie, 'idempotency-key': 'cron-test-obligation-1' },
  );
  expect(res.statusCode).toBe(201);
}

describe('the daily run Vercel Cron calls', () => {
  it('does not exist without a configured secret', async () => {
    t = await createTestApp();
    expect((await daily(`Bearer ${TOKEN}`)).statusCode).toBe(404);
  });

  it('refuses a missing or wrong bearer token', async () => {
    t = await createTestApp({ INTERNAL_TOKEN: TOKEN });
    expect((await daily()).statusCode).toBe(401);
    expect((await daily('Bearer wrong-secret-0123456789xx')).statusCode).toBe(401);
    expect((await daily(TOKEN)).statusCode).toBe(401);
  });

  it('sends what is coming due, then runs deletions, connection reads and e-CF resends', async () => {
    t = await createTestApp({ INTERNAL_TOKEN: TOKEN });
    await billDueTomorrow();
    const res = await daily(`Bearer ${TOKEN}`);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      reminders: { ok: true, result: { emails: 1, items: 1, trialReminders: 0, charges: 0, digests: 0, creditExpired: 0 } },
      deletions: { ok: true, result: { completed: 0, blocked: 0, expired: 0 } },
      connections: { ok: true, result: { read: 0, facts: 0, refused: 0 } },
      ecf: { ok: true, result: { resent: 0, answered: 0, waiting: 0 } },
    });
    expect(t.mail.jobs.filter((j) => j.kind === 'obligations-due')).toHaveLength(1);
  });

  it('keeps going when one step fails, and answers 500 naming it', async () => {
    t = await createTestApp({ INTERNAL_TOKEN: TOKEN });
    await billDueTomorrow();
    // A step that breaks outright (one refused email no longer does: it is skipped, see reminders.test.ts).
    t.app.get(DailyReminderRun).run = async () => {
      throw new Error('the reminder run broke');
    };
    const res = await daily(`Bearer ${TOKEN}`);
    expect(res.statusCode).toBe(500);
    const body = res.json();
    expect(body.reminders).toEqual({ ok: false, error: 'the reminder run broke' });
    expect(body.deletions.ok).toBe(true);
    expect(body.connections.ok).toBe(true);
    expect(body.ecf.ok).toBe(true);
  });
});

describe('environment', () => {
  const base = { DATABASE_URL: 'postgres://x@localhost/ufe', WEB_URL: 'https://app.ufe.test' };

  it("takes the internal token from Vercel's CRON_SECRET", () => {
    expect(loadEnv({ ...base, CRON_SECRET: TOKEN }).INTERNAL_TOKEN).toBe(TOKEN);
    expect(loadEnv({ ...base, INTERNAL_TOKEN: 'explicit-token-0123456789', CRON_SECRET: TOKEN }).INTERNAL_TOKEN).toBe('explicit-token-0123456789');
  });

  it('refuses to start in production without a Resend key', () => {
    expect(() => loadEnv({ ...base, NODE_ENV: 'production' })).toThrow(/RESEND_API_KEY/);
    expect(loadEnv({ ...base, NODE_ENV: 'production', RESEND_API_KEY: 're_test' }).RESEND_API_KEY).toBe('re_test');
  });
});
