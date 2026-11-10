import { and, eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { memberships } from '../src/db/schema';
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

let keys = 0;
const freshKey = () => `seat-test-${++keys}-0000`;

function request(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown, cookie?: string, key?: string) {
  return t.app.inject({
    method,
    url,
    ...(payload === undefined ? {} : { payload: payload as object }),
    headers: { ...(cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {}), ...(key ? { 'idempotency-key': key } : {}) },
  });
}

async function signIn(email: string): Promise<string> {
  const res = await request('POST', '/v1/auth/session', { email, password: PASSWORD });
  return res.cookies.find((c) => c.name === SESSION_COOKIE)!.value;
}

async function signedIn(email: string): Promise<string> {
  await request('POST', '/v1/auth/register', { email, password: PASSWORD });
  const job = [...t.mail.jobs].reverse().find((j) => j.kind === 'verify-email' && j.to === email);
  if (job?.kind !== 'verify-email') throw new Error('no verification email');
  await request('POST', '/v1/auth/verify', { token: new URL(job.verifyUrl).searchParams.get('token') });
  const res = await request('POST', '/v1/auth/session', { email, password: PASSWORD });
  return res.cookies.find((c) => c.name === SESSION_COOKIE)!.value;
}

type Entry = { who: { email: string } | null; targetKind: string; targetId: string; action: string; outcome: string; seatExpiresAt: string | null };

/** An owner with a business and an accountant holding a seat in it. */
async function seated(seatDays?: number) {
  const owner = await signedIn('duena@example.com');
  const personal: string = (await request('GET', '/v1/spaces', undefined, owner)).json().spaces[0].id;
  const shop: string = (await request('POST', '/v1/spaces', { kind: 'business', name: 'Colmado Rosa' }, owner)).json().space.id;
  const pro = await signedIn('contadora@example.com');
  const res = await request('POST', `/v1/spaces/${shop}/invitations`, { email: 'contadora@example.com', role: 'professional', ...(seatDays ? { seatDays } : {}) }, owner);
  if (res.statusCode !== 201) throw new Error(res.body);
  const job = t.mail.jobs.at(-1);
  if (job?.kind !== 'space-invitation') throw new Error('no invitation');
  expect((await request('POST', '/v1/invitations/accept', { token: new URL(job.acceptUrl).searchParams.get('token') }, pro)).statusCode).toBe(200);
  const ids = async (space: string, cookie = owner) =>
    Object.fromEntries(((await request('GET', `/v1/spaces/${space}/accounts`, undefined, cookie)).json().accounts as { id: string; templateKey: string | null }[]).filter((a) => a.templateKey).map((a) => [a.templateKey, a.id])) as Record<string, string>;
  const proId: string = (await request('GET', '/v1/auth/session', undefined, pro)).json().user.id;
  const s = { owner, personal, shop, pro, proId, ids, log: async (space = shop): Promise<Entry[]> => (await request('GET', `/v1/spaces/${space}/access-log`, undefined, s.owner)).json().entries };
  return s;
}

// The test clock reads 2026-11-14.
describe('US-130 a professional seat that expires', () => {
  it('FR-306: a seat lasts 90 days unless the owner chooses, and the grant is in the access log', async () => {
    const s = await seated();
    const members = (await request('GET', `/v1/spaces/${s.shop}/members`, undefined, s.owner)).json().members;
    const seat = members.find((m: { email: string }) => m.email === 'contadora@example.com');
    expect(seat).toMatchObject({ role: 'professional', seatExpiresAt: new Date(t.clock.now().getTime() + 90 * DAY).toISOString() });
    expect(members.find((m: { role: string }) => m.role === 'owner').seatExpiresAt).toBeNull();
    expect(await s.log()).toEqual([expect.objectContaining({ who: expect.objectContaining({ email: 'contadora@example.com' }), targetKind: 'seat', outcome: 'granted', seatExpiresAt: seat.seatExpiresAt })]);
    // The professional sees when it ends too.
    expect((await request('GET', '/v1/spaces', undefined, s.pro)).json().spaces.find((x: { id: string }) => x.id === s.shop)).toMatchObject({ role: 'professional', seatExpiresAt: seat.seatExpiresAt });
  });

  it('a length chosen at the invitation; only a professional seat has one', async () => {
    const s = await seated(30);
    const [row] = await t.db.select().from(memberships).where(and(eq(memberships.spaceId, s.shop), eq(memberships.userId, s.proId)));
    expect(row!.seatExpiresAt!.getTime() - t.clock.now().getTime()).toBe(30 * DAY);
    expect((await request('POST', `/v1/spaces/${s.shop}/invitations`, { email: 'cajero@example.com', role: 'contributor', seatDays: 30 }, s.owner)).json().error.code).toBe('seat_days_professional_only');
    expect((await request('POST', `/v1/spaces/${s.shop}/invitations`, { email: 'otro@example.com', role: 'professional', seatDays: 400 }, s.owner)).statusCode).toBe(400);
  });

  it('AC-31.2: once the seat ends, the next request is refused — and the owner sees the expiry in the access log, once', async () => {
    const s = await seated();
    expect((await request('GET', `/v1/spaces/${s.shop}/accounts`, undefined, s.pro)).statusCode).toBe(200);
    t.clock.advance(90 * DAY);
    // Sessions do not last that long; both sign in again.
    s.pro = await signIn('contadora@example.com');
    s.owner = await signIn('duena@example.com');
    const refused = await request('GET', `/v1/spaces/${s.shop}/accounts`, undefined, s.pro);
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error.code).toBe('seat_expired');
    await request('GET', `/v1/spaces/${s.shop}`, undefined, s.pro);
    expect((await s.log()).filter((e) => e.outcome === 'expired')).toEqual([expect.objectContaining({ targetKind: 'seat', who: expect.objectContaining({ email: 'contadora@example.com' }) })]);
    // The space no longer appears among theirs.
    expect((await request('GET', '/v1/spaces', undefined, s.pro)).json().spaces.map((x: { id: string }) => x.id)).not.toContain(s.shop);
    // The owner's own access is untouched.
    expect((await request('GET', `/v1/spaces/${s.shop}/accounts`, undefined, s.owner)).statusCode).toBe(200);
  });

  it('FR-306: the owner extends a seat — even one that ended — and can revoke it at any time; both are logged', async () => {
    const s = await seated();
    t.clock.advance(91 * DAY);
    s.pro = await signIn('contadora@example.com');
    s.owner = await signIn('duena@example.com');
    expect((await request('GET', `/v1/spaces/${s.shop}`, undefined, s.pro)).statusCode).toBe(403);
    const extended = await request('PUT', `/v1/spaces/${s.shop}/members/${s.proId}/seat`, { days: 60 }, s.owner);
    expect(extended.statusCode).toBe(200);
    expect(extended.json().members.find((m: { userId: string }) => m.userId === s.proId).seatExpiresAt).toBe(new Date(t.clock.now().getTime() + 60 * DAY).toISOString());
    expect((await request('GET', `/v1/spaces/${s.shop}`, undefined, s.pro)).statusCode).toBe(200);
    // Only the people who run the space extend it, and only a professional seat has an end.
    expect((await request('PUT', `/v1/spaces/${s.shop}/members/${s.proId}/seat`, { days: 365 }, s.pro)).statusCode).toBe(403);
    const ownerId: string = (await request('GET', '/v1/auth/session', undefined, s.owner)).json().user.id;
    expect((await request('PUT', `/v1/spaces/${s.shop}/members/${ownerId}/seat`, { days: 30 }, s.owner)).json().error.code).toBe('seat_not_found');

    expect((await request('DELETE', `/v1/spaces/${s.shop}/members/${s.proId}`, undefined, s.owner)).statusCode).toBe(204);
    expect((await request('GET', `/v1/spaces/${s.shop}`, undefined, s.pro)).statusCode).toBe(403);
    expect((await s.log()).map((e) => e.outcome)).toEqual(['revoked', 'extended', 'expired', 'granted']);
  });

  it('AC-31.1 / FR-307: a professional cannot post or close', async () => {
    const s = await seated();
    const b = await s.ids(s.shop, s.pro);
    const post = await request('POST', `/v1/spaces/${s.shop}/entries`, { date: '2026-11-01', description: 'Intento', lines: [{ accountId: b.bank, direction: 'debit', amountMinor: '100' }, { accountId: b.owner_capital, direction: 'credit', amountMinor: '100' }] }, s.pro, freshKey());
    expect(post.statusCode).toBe(403);
    expect((await request('POST', `/v1/spaces/${s.shop}/periods/closes`, { month: '2026-10' }, s.pro, freshKey())).statusCode).toBe(403);
  });

  it('AC-31.4 / FR-310: the owner’s private personal account is refused to the professional — from any path — and recorded', async () => {
    const s = await seated();
    const own = await s.ids(s.personal);
    // Asked for through the owner's personal space: not a member, refused, and recorded there.
    expect((await request('GET', `/v1/spaces/${s.personal}/accounts/${own.bank}/lines`, undefined, s.pro)).statusCode).toBe(403);
    // Asked for from inside the business: not found, as for anything that does not exist — and recorded.
    const inside = await request('GET', `/v1/spaces/${s.shop}/accounts/${own.bank}/lines`, undefined, s.pro);
    expect(inside.statusCode).toBe(404);
    expect(inside.body).not.toContain(s.personal);
    const log = await s.log(s.personal);
    expect(log).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ targetKind: 'space', targetId: s.personal, outcome: 'refused', who: expect.objectContaining({ email: 'contadora@example.com' }) }),
        expect.objectContaining({ targetKind: 'account', targetId: own.bank, outcome: 'refused', who: expect.objectContaining({ email: 'contadora@example.com' }) }),
      ]),
    );
    // A personal space can never be offered to a professional, whatever is asked.
    expect((await request('POST', `/v1/spaces/${s.personal}/invitations`, { email: 'contadora@example.com', role: 'professional' }, s.owner)).statusCode).toBe(400);
    // The access log is the owner's alone.
    expect((await request('GET', `/v1/spaces/${s.shop}/access-log`, undefined, s.pro)).statusCode).toBe(403);
  });

  it('AC-31.3 / FR-309: a business with no seat at all posts and closes on its own', async () => {
    const owner = await signedIn('solo@example.com');
    const shop: string = (await request('POST', '/v1/spaces', { kind: 'business', name: 'Taller Solo' }, owner)).json().space.id;
    const b = Object.fromEntries(((await request('GET', `/v1/spaces/${shop}/accounts`, undefined, owner)).json().accounts as { id: string; templateKey: string | null }[]).filter((a) => a.templateKey).map((a) => [a.templateKey, a.id])) as Record<string, string>;
    const sale = await request('POST', `/v1/spaces/${shop}/sales`, { kind: 'cash', moneyAccountId: b.cash_register, soldOn: '2026-10-10', lines: [{ description: 'Reparación', quantity: '1', unitPriceMinor: '150000' }] }, owner, freshKey());
    expect(sale.statusCode).toBe(201);
    await request('POST', `/v1/spaces/${shop}/cash-counts`, { accountId: b.cash_register, countedMinor: '150000', date: '2026-10-31' }, owner, freshKey());
    const closed = await request('POST', `/v1/spaces/${shop}/periods/closes`, { month: '2026-10' }, owner, freshKey());
    expect(closed.statusCode).toBe(201);
    const count = ((await t.db.execute(sql`select count(*)::int as n from memberships where space_id = ${shop} and role = 'professional'`)).rows[0] as { n: number }).n;
    expect(count).toBe(0);
  });
});
