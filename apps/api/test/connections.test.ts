import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { createTestApp, TestApp } from './test-app';

const PASSWORD = 'clave-segura-2026';
const DAY = 86_400_000;

let t: TestApp;

beforeEach(async () => {
  t = await createTestApp();
});
afterEach(async () => {
  await t.close();
});

function request(method: 'GET' | 'POST', url: string, payload?: unknown, cookie?: string) {
  return t.app.inject({ method, url, ...(payload === undefined ? {} : { payload: payload as object }), headers: cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {} });
}

async function signedIn(email: string): Promise<string> {
  await request('POST', '/v1/auth/register', { email, password: PASSWORD });
  const job = [...t.mail.jobs].reverse().find((j) => j.kind === 'verify-email' && j.to === email);
  if (job?.kind !== 'verify-email') throw new Error('no verification email');
  await request('POST', '/v1/auth/verify', { token: new URL(job.verifyUrl).searchParams.get('token') });
  const res = await request('POST', '/v1/auth/session', { email, password: PASSWORD });
  return res.cookies.find((c) => c.name === SESSION_COOKIE)!.value;
}

/** Ana's household, with Luis in it as a contributor. */
async function household() {
  const ana = await signedIn('ana@example.com');
  const casa: string = (await request('POST', '/v1/spaces', { kind: 'household', name: 'Casa' }, ana)).json().space.id;
  await request('POST', `/v1/spaces/${casa}/invitations`, { email: 'luis@example.com', role: 'contributor' }, ana);
  const luis = await signedIn('luis@example.com');
  const job = t.mail.jobs.find((j) => j.kind === 'space-invitation');
  if (job?.kind !== 'space-invitation') throw new Error('no invitation');
  await request('POST', '/v1/invitations/accept', { token: new URL(job.acceptUrl).searchParams.get('token') }, luis);
  return { ana, luis, casa };
}

const notice = (spaceId: string, cookie: string, query = 'provider=fake_bank&scopes=transactions,balances') => request('GET', `/v1/spaces/${spaceId}/connections/notice?${query}`, undefined, cookie);
const connect = (spaceId: string, cookie: string, body: Record<string, unknown>) => request('POST', `/v1/spaces/${spaceId}/connections`, { provider: 'fake_bank', scopes: ['balances'], accepted: true, ...body }, cookie);

// The test clock reads 2026-11-14.
describe('US-104 consent that says exactly what, for how long, and for which space', () => {
  it('FR-229: the notice says who asks, what is read, how often, for how long, and who will see it', async () => {
    const h = await household();
    expect((await request('GET', '/v1/connections/providers', undefined, h.ana)).json().providers).toMatchObject([{ key: 'fake_bank', testMode: true, frequency: 'daily' }]);
    const n = (await notice(h.casa, h.ana)).json().notice;
    expect(n).toMatchObject({
      provider: { key: 'fake_bank', name: 'Banco de Prueba', testMode: true },
      space: { id: h.casa, kind: 'household', name: 'Casa' },
      // In a fixed order, whatever order they were asked in.
      scopes: ['balances', 'transactions'],
      frequency: 'daily',
      months: 12, // FR-230: continuous access defaults to twelve months
      expiresAt: '2027-11-14T15:00:00.000Z',
      viewers: [
        { email: 'ana@example.com', role: 'owner' },
        { email: 'luis@example.com', role: 'contributor' },
      ],
    });
    expect(n.version).toMatch(/^\d{4}-\d{2}-\d{2}\/fake_bank@/);
    expect((await notice(h.casa, h.ana, 'provider=fake_bank&scopes=balances&months=3')).json().notice.expiresAt).toBe('2027-02-14T15:00:00.000Z');
  });

  it('AC-22.1: without a scope list or a space, a connection is refused', async () => {
    const h = await household();
    const version = (await notice(h.casa, h.ana)).json().notice.version;
    expect((await connect(h.casa, h.ana, { noticeVersion: version, scopes: [] })).statusCode).toBe(400);
    expect((await connect(h.casa, h.ana, { noticeVersion: version, scopes: undefined })).statusCode).toBe(400);
    expect((await request('POST', '/v1/connections', { provider: 'fake_bank', scopes: ['balances'], noticeVersion: version, accepted: true }, h.ana)).statusCode).toBe(404);
    expect((await notice(h.casa, h.ana, 'provider=fake_bank')).json().error.code).toBe('scopes_required');
    expect((await notice(h.casa, h.ana, 'provider=fake_bank&scopes=passwords')).statusCode).toBe(400);
    expect((await notice(h.casa, h.ana, 'provider=banco_x&scopes=balances')).json().error.code).toBe('provider_not_found');
    expect((await notice(h.casa, h.ana, 'provider=fake_bank&scopes=balances&months=24')).statusCode).toBe(400);
    // And the database itself will not hold a connection without one.
    const userId: string = (await request('GET', '/v1/auth/session', undefined, h.ana)).json().user.id;
    await expect(t.db.execute(sql`insert into connections (space_id, provider, scopes, status, notice_version, consented_by, consented_at, months, expires_at, created_at) values (${h.casa}, 'fake_bank', '[]', 'active', 'v', ${userId}, now(), 12, now() + interval '1 year', now())`)).rejects.toThrow();
  });

  it('FR-228, FR-234: consent records the notice shown, who gave it and when — and only the notice in force is accepted', async () => {
    const h = await household();
    const version = (await notice(h.casa, h.ana)).json().notice.version;
    expect((await connect(h.casa, h.ana, { noticeVersion: version, accepted: false })).statusCode).toBe(400);
    const stale = await connect(h.casa, h.ana, { noticeVersion: '2020-01-01/fake_bank@old' });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error).toMatchObject({ code: 'notice_changed', details: { noticeVersion: version } });

    const res = await connect(h.casa, h.ana, { noticeVersion: version, scopes: ['transactions', 'accounts'], months: 6 });
    expect(res.statusCode).toBe(201);
    const c = res.json().connection;
    expect(c).toMatchObject({
      provider: { key: 'fake_bank' },
      scopes: ['accounts', 'transactions'],
      status: 'active',
      noticeVersion: version,
      consentedBy: 'ana@example.com',
      consentedAt: '2026-11-14T15:00:00.000Z',
      months: 6,
      expiresAt: '2027-05-14T15:00:00.000Z',
      events: [{ kind: 'consented', actor: 'user', actorEmail: 'ana@example.com', noticeVersion: version, at: '2026-11-14T15:00:00.000Z' }],
    });
    // The provider's grant is kept apart, and never shown.
    expect(res.body).not.toContain('fake_grant');
    expect((await t.db.execute(sql`select count(*)::int as n from connection_credentials where connection_id = ${c.id}`)).rows[0]).toEqual({ n: 1 });
    // What happened is never rewritten.
    await expect(t.db.execute(sql`update connection_events set reason = 'x' where connection_id = ${c.id}`)).rejects.toThrow();
  });

  it('FR-227, FR-233: per space — those who run it connect, everyone in it sees, no other space does', async () => {
    const h = await household();
    const version = (await notice(h.casa, h.ana)).json().notice.version;
    // Luis contributes; connecting the household is not his to do.
    expect((await notice(h.casa, h.luis)).statusCode).toBe(403);
    expect((await connect(h.casa, h.luis, { noticeVersion: version })).statusCode).toBe(403);
    await connect(h.casa, h.ana, { noticeVersion: version });
    expect((await request('GET', `/v1/spaces/${h.casa}/connections`, undefined, h.luis)).json().connections).toHaveLength(1);
    // Ana's personal space has none.
    const personal: string = (await request('GET', '/v1/spaces', undefined, h.ana)).json().spaces.find((s: { kind: string }) => s.kind === 'personal').id;
    expect((await request('GET', `/v1/spaces/${personal}/connections`, undefined, h.ana)).json().connections).toEqual([]);
    // Luis cannot even look at it.
    expect((await request('GET', `/v1/spaces/${personal}/connections`, undefined, h.luis)).statusCode).toBe(403);
  });

  it('FR-230: at its end date a connection is expired — read from the date, not left running', async () => {
    const h = await household();
    const version = (await notice(h.casa, h.ana)).json().notice.version;
    await connect(h.casa, h.ana, { noticeVersion: version, months: 1 });
    t.clock.advance(31 * DAY);
    const again = (await request('POST', '/v1/auth/session', { email: 'ana@example.com', password: PASSWORD })).cookies.find((c) => c.name === SESSION_COOKIE)!.value;
    expect((await request('GET', `/v1/spaces/${h.casa}/connections`, undefined, again)).json().connections[0].status).toBe('expired');
  });
});
