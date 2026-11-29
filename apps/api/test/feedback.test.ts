import { sql } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { pathOnly } from '../src/feedback/feedback.service';
import { createTestApp, TestApp } from './test-app';

const PASSWORD = 'clave-segura-2026';
const TOKEN = 'internal-test-token-0123456789';
let t: TestApp;

afterEach(async () => {
  await t.close();
});

function request(method: 'GET' | 'POST', url: string, payload?: unknown, cookie?: string, headers: Record<string, string> = {}) {
  return t.app.inject({ method, url, ...(payload === undefined ? {} : { payload: payload as object }), headers: { ...(cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {}), ...headers } });
}

async function signedIn(email: string): Promise<string> {
  await request('POST', '/v1/auth/register', { email, password: PASSWORD });
  const job = [...t.mail.jobs].reverse().find((j) => j.kind === 'verify-email' && j.to === email);
  if (job?.kind !== 'verify-email') throw new Error('no verification email');
  await request('POST', '/v1/auth/verify', { token: new URL(job.verifyUrl).searchParams.get('token') });
  const res = await request('POST', '/v1/auth/session', { email, password: PASSWORD });
  return res.cookies.find((c) => c.name === SESSION_COOKIE)!.value;
}

const note = (body: Record<string, unknown> = {}) => ({ category: 'idea', message: 'Me gustaría ver el ITBIS del mes en Inicio.', page: '/inicio', locale: 'es', contactAllowed: true, ...body });

describe('feedback to the team', () => {
  it('is kept, emailed to the team’s inbox with the sender’s address, and listed back to the sender only', async () => {
    t = await createTestApp({ FEEDBACK_EMAIL: 'equipo@example.com' });
    const rosa = await signedIn('rosa@example.com');
    const res = await request('POST', '/v1/me/feedback', note({ page: '/ventas/e-cf?saleId=123#top' }), rosa);
    expect(res.statusCode).toBe(201);
    const sent = res.json().feedback;
    expect(sent).toMatchObject({ category: 'idea', message: 'Me gustaría ver el ITBIS del mes en Inicio.', page: '/ventas/e-cf', contactAllowed: true });
    const mail = t.mail.jobs.find((j) => j.kind === 'feedback-received');
    expect(mail).toMatchObject({ to: 'equipo@example.com', fromEmail: 'rosa@example.com', contactAllowed: true, category: 'idea', page: '/ventas/e-cf', senderLocale: 'es' });

    expect((await request('GET', '/v1/me/feedback', undefined, rosa)).json().feedback.map((f: { id: string }) => f.id)).toEqual([sent.id]);
    const luis = await signedIn('luis@example.com');
    expect((await request('GET', '/v1/me/feedback', undefined, luis)).json().feedback).toEqual([]);
  });

  it('is kept without an inbox set, and the team reads it through the internal route', async () => {
    t = await createTestApp({ INTERNAL_TOKEN: TOKEN });
    const rosa = await signedIn('rosa@example.com');
    expect((await request('POST', '/v1/me/feedback', note({ category: 'problem', contactAllowed: false }), rosa)).statusCode).toBe(201);
    expect(t.mail.jobs.some((j) => j.kind === 'feedback-received')).toBe(false);
    expect((await request('GET', '/v1/internal/feedback')).statusCode).toBe(401);
    const all = (await request('GET', '/v1/internal/feedback', undefined, undefined, { 'x-internal-token': TOKEN })).json().feedback;
    expect(all).toMatchObject([{ category: 'problem', fromEmail: 'rosa@example.com', contactAllowed: false, locale: 'es' }]);
  });

  it('refuses what is not feedback, and more than ten messages a day from one person', async () => {
    t = await createTestApp();
    const rosa = await signedIn('rosa@example.com');
    expect((await request('POST', '/v1/me/feedback', note({ message: '   ' }), rosa)).statusCode).toBe(400);
    expect((await request('POST', '/v1/me/feedback', note({ category: 'complaint' }), rosa)).statusCode).toBe(400);
    expect((await request('POST', '/v1/me/feedback', note({ message: 'x'.repeat(2001) }), rosa)).statusCode).toBe(400);
    expect((await request('POST', '/v1/me/feedback', note())).statusCode).toBe(401);
    for (let i = 0; i < 10; i++) expect((await request('POST', '/v1/me/feedback', note({ message: `Idea ${i}` }), rosa)).statusCode).toBe(201);
    const eleventh = await request('POST', '/v1/me/feedback', note(), rosa);
    expect(eleventh.statusCode).toBe(429);
    expect(eleventh.json().error.code).toBe('feedback_limit');
    t.clock.advance(86_400_000 + 1000);
    expect((await request('POST', '/v1/me/feedback', note(), rosa)).statusCode).toBe(201);
  });

  it('keeps a page as a path only: no query, no host', async () => {
    t = await createTestApp();
    expect(pathOnly('/ventas?x=1#y')).toBe('/ventas');
    expect(pathOnly('https://evil.example/ventas')).toBeNull();
    expect(pathOnly('//evil.example')).toBeNull();
    expect(pathOnly(undefined)).toBeNull();
    // And the database holds it to that.
    const rosa = await signedIn('rosa@example.com');
    await request('POST', '/v1/me/feedback', note(), rosa);
    await expect(t.db.execute(sql`update feedback set page = '/x?token=abc'`)).rejects.toThrow();
  });
});
