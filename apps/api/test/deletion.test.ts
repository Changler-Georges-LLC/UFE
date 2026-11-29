import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RETAINED_AFTER_DELETION } from '@ufe/shared';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { createTestApp, TestApp } from './test-app';

const PASSWORD = 'clave-segura-2026';
const TOKEN = 'internal-test-token-0123456789';
const DAY = 86_400_000;

let t: TestApp;

beforeEach(async () => {
  t = await createTestApp({ INTERNAL_TOKEN: TOKEN });
});
afterEach(async () => {
  await t.close();
});

let keys = 0;
const freshKey = () => `deletion-test-${++keys}-0000`;

function request(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown, cookie?: string, headers: Record<string, string> = {}) {
  return t.app.inject({
    method,
    url,
    ...(payload === undefined ? {} : { payload: payload as object }),
    headers: { ...(cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {}), ...headers },
  });
}

async function signedIn(email: string): Promise<string> {
  await request('POST', '/v1/auth/register', { email, password: PASSWORD });
  const job = [...t.mail.jobs].reverse().find((j) => j.kind === 'verify-email' && j.to === email);
  if (job?.kind !== 'verify-email') throw new Error('no verification email');
  await request('POST', '/v1/auth/verify', { token: new URL(job.verifyUrl).searchParams.get('token') });
  const res = await request('POST', '/v1/auth/session', { email, password: PASSWORD });
  return res.cookies.find((c) => c.name === SESSION_COOKIE)!.value;
}

const count = async (q: ReturnType<typeof sql>) => Number(((await t.db.execute(q)).rows[0] as { n: string | number }).n);
const run = () => request('POST', '/v1/internal/deletions/run', undefined, undefined, { 'x-internal-token': TOKEN });

/** A person with a personal space holding an entry, and a business of their own with a sale and a document. */
async function person(email = 'ana@example.com') {
  const cookie = await signedIn(email);
  const personal: string = (await request('GET', '/v1/spaces', undefined, cookie)).json().spaces[0].id;
  await request('POST', `/v1/spaces/${personal}/accounts`, { kind: 'bank', name: 'Popular', openingBalanceMinor: '4500000', openingDate: '2026-11-01' }, cookie, { 'idempotency-key': freshKey() });
  const business: string = (await request('POST', '/v1/spaces', { kind: 'business', name: 'Colmado Ana' }, cookie)).json().space.id;
  const accounts = (await request('GET', `/v1/spaces/${business}/accounts`, undefined, cookie)).json().accounts as { id: string; templateKey: string | null }[];
  const cash = accounts.find((a) => a.templateKey === 'cash_register')!.id;
  const sale = await request('POST', `/v1/spaces/${business}/sales`, { kind: 'cash', moneyAccountId: cash, soldOn: '2026-11-10', lines: [{ description: 'Arroz', quantity: '2', unitPriceMinor: '8000' }] }, cookie, { 'idempotency-key': freshKey() });
  const entryId = ((await t.db.execute(sql`select entry_id from sales where id = ${sale.json().sale.id}`)).rows[0] as { entry_id: string }).entry_id;
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('recibo')]);
  await t.app.inject({ method: 'POST', url: `/v1/spaces/${business}/entries/${entryId}/attachments`, payload: png, headers: { cookie: `${SESSION_COOKIE}=${cookie}`, 'content-type': 'image/png', 'x-filename': 'recibo.png' } });
  const userId: string = (await request('GET', '/v1/auth/session', undefined, cookie)).json().user.id;
  return { cookie, personal, business, userId, email };
}

const rowsOf = async (spaceId: string) =>
  count(sql`select (select count(*) from journal_entries where space_id = ${spaceId}) + (select count(*) from accounts where space_id = ${spaceId}) + (select count(*) from documents where space_id = ${spaceId}) + (select count(*) from spaces where id = ${spaceId}) as n`);

// The test clock reads 2026-11-14.
describe('US-068 deleting a space', () => {
  it('FR-138: needs the password and the export offered first; then the space and everything in it are gone', async () => {
    const a = await person();
    // No offer yet: refused, and pointed at the export.
    const blind = await request('POST', `/v1/spaces/${a.business}/deletion`, { password: PASSWORD, offerId: '00000000-0000-4000-8000-000000000000' }, a.cookie);
    expect(blind.statusCode).toBe(409);
    expect(blind.json().error).toMatchObject({ code: 'export_not_offered', details: { exportPath: '/exportar' } });

    const preview = (await request('GET', `/v1/spaces/${a.business}/deletion`, undefined, a.cookie)).json().deletion;
    expect(preview).toMatchObject({ exportPath: '/exportar', refusal: null, space: { id: a.business, kind: 'business', name: 'Colmado Ana', documents: 1, otherMembers: 0 } });
    expect(preview.space.entries).toBeGreaterThan(0);

    const wrong = await request('POST', `/v1/spaces/${a.business}/deletion`, { password: 'otra-clave-123', offerId: preview.offerId }, a.cookie);
    expect(wrong.statusCode).toBe(403);
    expect(wrong.json().error.code).toBe('wrong_password');
    expect(await rowsOf(a.business)).toBeGreaterThan(0);

    const done = await request('POST', `/v1/spaces/${a.business}/deletion`, { password: PASSWORD, offerId: preview.offerId }, a.cookie);
    expect(done.statusCode, done.body).toBe(204);
    expect(await rowsOf(a.business)).toBe(0);
    expect(await count(sql`select count(*) as n from attachments where space_id = ${a.business}`)).toBe(0);
    // The personal space is untouched, and the trail keeps one line: the space removed, and by whom.
    expect(await rowsOf(a.personal)).toBeGreaterThan(0);
    const trail = (await t.db.execute(sql`select action, object_table, actor_user_id from audit_events where space_id = ${a.business} and action = 'delete'`)).rows;
    expect(trail).toEqual([{ action: 'delete', object_table: 'spaces', actor_user_id: a.userId }]);
    // The ledger is still closed to deletes for everyone else.
    await expect(t.db.execute(sql`delete from journal_entries where space_id = ${a.personal}`)).rejects.toThrow();
    // The session that had it active lands on the personal space.
    expect((await request('GET', '/v1/auth/session', undefined, a.cookie)).json().activeSpaceId).toBe(a.personal);
  });

  it('AC-01.5: a personal space is never deleted on its own — refused with the reason and the export path', async () => {
    const a = await person();
    const preview = (await request('GET', `/v1/spaces/${a.personal}/deletion`, undefined, a.cookie)).json().deletion;
    expect(preview.refusal).toBe('personal_space_not_deletable');
    const res = await request('POST', `/v1/spaces/${a.personal}/deletion`, { password: PASSWORD, offerId: preview.offerId }, a.cookie);
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatchObject({ code: 'personal_space_not_deletable', details: { hasEntries: true, exportPath: '/exportar' } });
    expect(await rowsOf(a.personal)).toBeGreaterThan(0);
  });

  it('only the owner, and only while nobody else is in it', async () => {
    const a = await person();
    const luis = await signedIn('luis@example.com');
    await request('POST', `/v1/spaces/${a.business}/invitations`, { email: 'luis@example.com', role: 'administrator' }, a.cookie);
    const job = t.mail.jobs.at(-1);
    if (job?.kind !== 'space-invitation') throw new Error('no invitation');
    await request('POST', '/v1/invitations/accept', { token: new URL(job.acceptUrl).searchParams.get('token') }, luis);
    expect((await request('GET', `/v1/spaces/${a.business}/deletion`, undefined, luis)).statusCode).toBe(403);
    const preview = (await request('GET', `/v1/spaces/${a.business}/deletion`, undefined, a.cookie)).json().deletion;
    expect(preview.refusal).toBe('space_has_members');
    const res = await request('POST', `/v1/spaces/${a.business}/deletion`, { password: PASSWORD, offerId: preview.offerId }, a.cookie);
    expect(res.json().error.code).toBe('space_has_members');
  });
});

describe('US-068 deleting the account', () => {
  it('AC-12.4: asked for with the password, carried out when the delay has passed — the account and its spaces removed, the retention note sent', async () => {
    const a = await person();
    const preview = (await request('GET', '/v1/me/deletion', undefined, a.cookie)).json().deletion;
    expect(preview).toMatchObject({ state: null, delayDays: 14, retentionYears: 10, retained: [...RETAINED_AFTER_DELETION], blockers: [], leaves: [] });
    expect(preview.deletes.map((s: { id: string }) => s.id).sort()).toEqual([a.personal, a.business].sort());

    // Something they told the team, which goes with them.
    expect((await request('POST', '/v1/me/feedback', { category: 'idea', message: 'Una idea', locale: 'es', contactAllowed: true }, a.cookie)).statusCode).toBe(201);
    const asked = await request('POST', '/v1/me/deletion', { password: PASSWORD, offerId: preview.offerId }, a.cookie);
    expect(asked.statusCode, asked.body).toBe(201);
    expect(asked.json().state).toMatchObject({ status: 'scheduled', scheduledFor: '2026-11-28T15:00:00.000Z' });
    expect(t.mail.jobs.at(-1)).toMatchObject({ kind: 'account-deletion-scheduled', to: a.email, scheduledFor: '2026-11-28T15:00:00.000Z' });

    expect((await request('GET', '/v1/me/deletion/state', undefined, a.cookie)).json().state).toMatchObject({ status: 'scheduled' });
    // Before the delay passes nothing happens, and everything still works.
    expect((await run()).json()).toMatchObject({ completed: 0, blocked: 0 });
    expect(await rowsOf(a.personal)).toBeGreaterThan(0);
    expect((await request('GET', '/v1/auth/session', undefined, a.cookie)).statusCode).toBe(200);

    t.clock.advance(14 * DAY);
    expect((await run()).json()).toMatchObject({ completed: 1, blocked: 0 });
    expect(await rowsOf(a.personal)).toBe(0);
    expect(await rowsOf(a.business)).toBe(0);
    // Signed out, and the email no longer signs anyone in — it can be registered afresh.
    expect((await request('GET', '/v1/auth/session', undefined, a.cookie)).statusCode).toBe(401);
    expect((await request('POST', '/v1/auth/session', { email: a.email, password: PASSWORD })).statusCode).toBe(401);
    const left = (await t.db.execute(sql`select email, password_hash, deleted_at from users where id = ${a.userId}`)).rows[0] as { email: string; password_hash: string; deleted_at: Date | null };
    expect(left.email).not.toContain('ana');
    expect(left.password_hash).toBe('!');
    expect(left.deleted_at).not.toBeNull();
    expect(await count(sql`select count(*) as n from sessions where user_id = ${a.userId}`)).toBe(0);
    expect(await count(sql`select count(*) as n from feedback where user_id = ${a.userId}`)).toBe(0);
    // The note: exactly what remains, and for how long.
    expect(t.mail.jobs.at(-1)).toEqual({ kind: 'account-deleted', to: a.email, locale: 'es', deletedAt: '2026-11-28T15:00:00.000Z', retained: [...RETAINED_AFTER_DELETION], retentionYears: 10 });
    expect((await t.db.execute(sql`select status from account_deletions where user_id = ${a.userId}`)).rows).toEqual([{ status: 'completed' }]);
    // And what remains is what the note says: the trail of the spaces, without figures.
    expect(await count(sql`select count(*) as n from audit_events where space_id = ${a.business}`)).toBeGreaterThan(0);
    // Re-registering with the same email works.
    expect((await request('POST', '/v1/auth/register', { email: a.email, password: PASSWORD })).statusCode).toBeLessThan(300);
  });

  it('can be cancelled before the delay passes; a second request needs a fresh offer and the password', async () => {
    const a = await person();
    const preview = (await request('GET', '/v1/me/deletion', undefined, a.cookie)).json().deletion;
    expect((await request('POST', '/v1/me/deletion', { password: 'mal', offerId: preview.offerId }, a.cookie)).json().error.code).toBe('wrong_password');
    expect((await request('POST', '/v1/me/deletion', { password: PASSWORD, offerId: preview.offerId }, a.cookie)).statusCode).toBe(201);
    expect((await request('POST', '/v1/me/deletion', { password: PASSWORD, offerId: preview.offerId }, a.cookie)).json().error.code).toBe('deletion_already_scheduled');
    expect((await request('DELETE', '/v1/me/deletion', undefined, a.cookie)).statusCode).toBe(204);
    // An offer goes stale after an hour.
    t.clock.advance(2 * 3_600_000);
    expect((await request('POST', '/v1/me/deletion', { password: PASSWORD, offerId: preview.offerId }, a.cookie)).json().error.code).toBe('export_not_offered');
    t.clock.advance(15 * DAY);
    expect((await run()).json()).toMatchObject({ completed: 0 });
    expect(await rowsOf(a.personal)).toBeGreaterThan(0);
  });

  it('spaces owned with others block it; spaces of others are left, and what was recorded there stays', async () => {
    const a = await person();
    const luis = await signedIn('luis@example.com');
    const casa: string = (await request('POST', '/v1/spaces', { kind: 'household', name: 'Casa de Luis' }, luis)).json().space.id;
    await request('POST', `/v1/spaces/${casa}/invitations`, { email: a.email, role: 'contributor' }, luis);
    let job = t.mail.jobs.at(-1);
    if (job?.kind !== 'space-invitation') throw new Error('no invitation');
    await request('POST', '/v1/invitations/accept', { token: new URL(job.acceptUrl).searchParams.get('token') }, a.cookie);
    const posted = await request('POST', `/v1/spaces/${casa}/accounts`, { kind: 'cash', name: 'Cartera de Ana', openingBalanceMinor: '150000', openingDate: '2026-11-12' }, a.cookie, { 'idempotency-key': freshKey() });
    expect(posted.statusCode, posted.body).toBe(201);

    // Luis joins Ana's business too: now Ana cannot delete her account until he is not there.
    await request('POST', `/v1/spaces/${a.business}/invitations`, { email: 'luis@example.com', role: 'viewer' }, a.cookie);
    job = t.mail.jobs.at(-1);
    if (job?.kind !== 'space-invitation') throw new Error('no invitation');
    await request('POST', '/v1/invitations/accept', { token: new URL(job.acceptUrl).searchParams.get('token') }, luis);
    const blocked = (await request('GET', '/v1/me/deletion', undefined, a.cookie)).json().deletion;
    expect(blocked.blockers.map((s: { id: string }) => s.id)).toEqual([a.business]);
    expect(blocked.leaves).toEqual([{ id: casa, kind: 'household', name: 'Casa de Luis' }]);
    expect((await request('POST', '/v1/me/deletion', { password: PASSWORD, offerId: blocked.offerId }, a.cookie)).json().error.code).toBe('owned_space_has_members');

    const luisId: string = (await request('GET', '/v1/auth/session', undefined, luis)).json().user.id;
    await request('DELETE', `/v1/spaces/${a.business}/members/${luisId}`, undefined, a.cookie);
    const preview = (await request('GET', '/v1/me/deletion', undefined, a.cookie)).json().deletion;
    expect((await request('POST', '/v1/me/deletion', { password: PASSWORD, offerId: preview.offerId }, a.cookie)).statusCode).toBe(201);
    t.clock.advance(14 * DAY);
    expect((await run()).json()).toMatchObject({ completed: 1 });

    // Luis's household is still there, with Ana's entry in it, attributed to her id — a former member.
    expect(await count(sql`select count(*) as n from journal_entries where space_id = ${casa} and actor_user_id = ${a.userId}`)).toBeGreaterThan(0);
    expect((await t.db.execute(sql`select status from memberships where space_id = ${casa} and user_id = ${a.userId}`)).rows).toEqual([{ status: 'removed' }]);
    const members = (await request('GET', `/v1/spaces/${casa}/members`, undefined, luis)).json();
    expect(JSON.stringify(members)).not.toContain(a.email);
  });

  it('only the worker can run deletions', async () => {
    expect((await request('POST', '/v1/internal/deletions/run')).statusCode).toBe(401);
  });
});
