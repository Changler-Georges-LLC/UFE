import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { createTestApp, TestApp } from './test-app';

const PASSWORD = 'clave-segura-2026';
const NEW = 'otra-clave-segura-2027';

let t: TestApp;

beforeEach(async () => {
  t = await createTestApp();
});
afterEach(async () => {
  await t.close();
});

const request = (method: 'GET' | 'POST', url: string, payload?: unknown, cookie?: string) =>
  t.app.inject({ method, url, ...(payload === undefined ? {} : { payload: payload as object }), headers: cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {} });

async function signIn(email: string, password = PASSWORD): Promise<string | null> {
  const res = await request('POST', '/v1/auth/session', { email, password });
  return res.cookies.find((c) => c.name === SESSION_COOKIE)?.value ?? null;
}

describe('US-070 changing the password while signed in', () => {
  it('needs the current one; signs out the other devices, keeps this one, and says so by email', async () => {
    await request('POST', '/v1/auth/register', { email: 'ana@example.com', password: PASSWORD });
    const job = t.mail.jobs.find((j) => j.kind === 'verify-email');
    if (job?.kind !== 'verify-email') throw new Error('no verification email');
    await request('POST', '/v1/auth/verify', { token: new URL(job.verifyUrl).searchParams.get('token') });
    const phone = (await signIn('ana@example.com'))!;
    const laptop = (await signIn('ana@example.com'))!;

    const wrong = await request('POST', '/v1/auth/password/change', { currentPassword: 'no-es-esta', newPassword: NEW }, laptop);
    expect(wrong.statusCode).toBe(403);
    expect(wrong.json().error.code).toBe('wrong_password');
    const same = await request('POST', '/v1/auth/password/change', { currentPassword: PASSWORD, newPassword: PASSWORD }, laptop);
    expect(same.json().error.code).toBe('same_password');
    expect((await request('POST', '/v1/auth/password/change', { currentPassword: PASSWORD, newPassword: 'corta' }, laptop)).statusCode).toBe(400);

    expect((await request('POST', '/v1/auth/password/change', { currentPassword: PASSWORD, newPassword: NEW }, laptop)).statusCode).toBe(204);
    expect((await request('GET', '/v1/auth/session', undefined, laptop)).statusCode).toBe(200);
    expect((await request('GET', '/v1/auth/session', undefined, phone)).statusCode).toBe(401);
    expect(await signIn('ana@example.com')).toBeNull();
    expect(await signIn('ana@example.com', NEW)).not.toBeNull();
    expect(t.mail.jobs.at(-1)).toMatchObject({ kind: 'password-changed', to: 'ana@example.com' });
  });

  it('is limited like any password check', async () => {
    await request('POST', '/v1/auth/register', { email: 'luis@example.com', password: PASSWORD });
    const job = t.mail.jobs.find((j) => j.kind === 'verify-email');
    if (job?.kind !== 'verify-email') throw new Error('no verification email');
    await request('POST', '/v1/auth/verify', { token: new URL(job.verifyUrl).searchParams.get('token') });
    const cookie = (await signIn('luis@example.com'))!;
    for (let i = 0; i < 5; i++) await request('POST', '/v1/auth/password/change', { currentPassword: `mala-${i}`, newPassword: NEW }, cookie);
    expect((await request('POST', '/v1/auth/password/change', { currentPassword: PASSWORD, newPassword: NEW }, cookie)).statusCode).toBe(429);
  });
});
