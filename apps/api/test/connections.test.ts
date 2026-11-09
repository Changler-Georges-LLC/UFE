import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { ConnectionProviders, FakeConnectionProviders } from '../src/connections/connection-provider';
import { ConnectionsService } from '../src/connections/connections.service';
import { unzip } from '../src/documents/zip';
import { freshnessOf } from '@ufe/shared';
import { createTestApp, TestApp } from './test-app';

const PASSWORD = 'clave-segura-2026';
const DAY = 86_400_000;
const TOKEN = 'internal-test-token-0123456789';

let t: TestApp;

beforeEach(async () => {
  t = await createTestApp({ INTERNAL_TOKEN: TOKEN });
});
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

const again = async (email: string) => (await request('POST', '/v1/auth/session', { email, password: PASSWORD })).cookies.find((c) => c.name === SESSION_COOKIE)!.value;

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

type View = { id: string; status: string; reconsentRequired: boolean; ended: { kind: string; actor: string; reason: string | null } | null; facts: number; events: { kind: string; actor: string; reason: string | null }[] };
const views = async (spaceId: string, cookie: string) => (await request('GET', `/v1/spaces/${spaceId}/connections`, undefined, cookie)).json().connections as View[];
const sync = async () => (await request('POST', '/v1/internal/connections/sync', undefined, undefined, { 'x-internal-token': TOKEN })).json() as { read: number; facts: number; refused: number };
const factCount = async (id: string) => ((await t.db.execute(sql`select count(*)::int as n from connection_facts where connection_id = ${id}`)).rows[0] as { n: number }).n;

/** Ana's household, connected to read balances and transactions. */
async function connected() {
  const h = await household();
  const version = (await notice(h.casa, h.ana)).json().notice.version;
  const id: string = (await connect(h.casa, h.ana, { noticeVersion: version, scopes: ['balances', 'transactions'] })).json().connection.id;
  return { ...h, id, fake: t.app.get(ConnectionProviders) as FakeConnectionProviders };
}

describe('US-105 ending a connection in one action', () => {
  it('FR-231, AC-22.3: revoked, the grant is gone in that request — the next read fails at once and writes nothing; what came before stays', async () => {
    const c = await connected();
    expect(await sync()).toEqual({ read: 1, facts: 4, refused: 0 }); // two balances, two transactions — no accounts: not asked for
    expect(await sync()).toEqual({ read: 1, facts: 0, refused: 0 }); // the same facts again are the same facts

    const res = await request('POST', `/v1/spaces/${c.casa}/connections/${c.id}/revoke`, { reason: 'privacy' }, c.ana);
    expect(res.statusCode).toBe(200);
    expect(res.json().connection).toMatchObject({ status: 'revoked', reconsentRequired: false, ended: { kind: 'revoked', actor: 'user', reason: 'privacy' }, facts: 4 });
    expect((await t.db.execute(sql`select count(*)::int as n from connection_credentials where connection_id = ${c.id}`)).rows[0]).toEqual({ n: 0 });

    await expect(t.app.get(ConnectionsService).read(c.id)).rejects.toMatchObject({ response: { error: { code: 'connection_revoked' } } });
    t.clock.advance(1 * DAY);
    expect(await sync()).toEqual({ read: 0, facts: 0, refused: 0 });
    expect(await factCount(c.id)).toBe(4);
    // Ending it again records nothing more.
    await request('POST', `/v1/spaces/${c.casa}/connections/${c.id}/revoke`, {}, await again('ana@example.com'));
    expect((await views(c.casa, await again('ana@example.com')))[0]!.events.filter((e) => e.kind === 'revoked')).toHaveLength(1);
  });

  it('AC-22.3: ended while the provider is answering, what it sent is dropped — no fact is written', async () => {
    const c = await connected();
    const service = t.app.get(ConnectionsService);
    // (Called on the service: the test database has one connection, so a second request could not run alongside.)
    c.fake.duringFetch = async () => {
      c.fake.duringFetch = null;
      await service.revokeAs('platform', c.id, 'Credenciales comprometidas');
    };
    expect(await service.sync()).toEqual({ read: 0, facts: 0, refused: 1 });
    expect(await factCount(c.id)).toBe(0);
  });

  it('FR-232, AC-22.2: when the provider’s terms change, the connection is suspended — no read until the person agrees to the new notice', async () => {
    const c = await connected();
    c.fake.termsVersion = '2026-12-01';
    expect((await views(c.casa, c.ana))[0]).toMatchObject({ status: 'suspended', reconsentRequired: true });
    expect(await sync()).toEqual({ read: 0, facts: 0, refused: 1 });
    expect((await views(c.casa, c.ana))[0]).toMatchObject({ status: 'suspended', ended: { kind: 'suspended', actor: 'provider', reason: 'terms_changed' } });
    await expect(t.app.get(ConnectionsService).read(c.id)).rejects.toMatchObject({ response: { error: { code: 'reconsent_required' } } });
    expect(await factCount(c.id)).toBe(0);

    const fresh = (await request('GET', `/v1/spaces/${c.casa}/connections/${c.id}/notice`, undefined, c.ana)).json().notice;
    expect(fresh.version).toContain('fake_bank@2026-12-01');
    expect(fresh.scopes).toEqual(['balances', 'transactions']);
    expect((await request('POST', `/v1/spaces/${c.casa}/connections/${c.id}/reconsent`, { noticeVersion: 'old', accepted: true }, c.ana)).json().error.code).toBe('notice_changed');
    const back = await request('POST', `/v1/spaces/${c.casa}/connections/${c.id}/reconsent`, { noticeVersion: fresh.version, accepted: true }, c.ana);
    expect(back.json().connection).toMatchObject({ status: 'active', reconsentRequired: false, ended: null });
    expect(back.json().connection.events.map((e: { kind: string }) => e.kind)).toEqual(['consented', 'suspended', 'reconsented']);
    expect(await sync()).toEqual({ read: 1, facts: 4, refused: 0 });
  });

  it('FR-236: the provider, or the platform on a security ground, can end it — the reason is recorded and shown; those who only contribute cannot', async () => {
    const c = await connected();
    expect((await request('POST', `/v1/spaces/${c.casa}/connections/${c.id}/revoke`, {}, c.luis)).statusCode).toBe(403);
    const internal = (body: unknown, token = TOKEN) => request('POST', `/v1/internal/connections/${c.id}/revoke`, body, undefined, { 'x-internal-token': token });
    expect((await internal({ actor: 'platform', reason: 'Credenciales comprometidas' }, 'wrong-token-0123456789x')).statusCode).toBe(401);
    expect((await internal({ actor: 'platform' })).statusCode).toBe(400);
    expect((await internal({ actor: 'platform', reason: 'Credenciales comprometidas' })).statusCode).toBe(204);
    const [v] = await views(c.casa, c.luis);
    expect(v).toMatchObject({ status: 'revoked', ended: { kind: 'revoked', actor: 'platform', reason: 'Credenciales comprometidas' } });
    // Ended is ended: there is nothing to agree to again.
    expect((await request('GET', `/v1/spaces/${c.casa}/connections/${c.id}/notice`, undefined, c.ana)).json().error.code).toBe('connection_revoked');
  });
});

/** Ana's business, connected to read accounts, balances and transactions. */
async function business() {
  const ana = await signedIn('ana@example.com');
  const shop: string = (await request('POST', '/v1/spaces', { kind: 'business', name: 'Colmado Ana' }, ana)).json().space.id;
  const n = (await notice(shop, ana, 'provider=fake_bank&scopes=accounts,balances,transactions')).json().notice;
  const id: string = (await connect(shop, ana, { noticeVersion: n.version, scopes: ['accounts', 'balances', 'transactions'] })).json().connection.id;
  return { ana, shop, id, notice: n, fake: t.app.get(ConnectionProviders) as FakeConnectionProviders };
}
const factsOf = async (id: string) => (await t.db.execute(sql`select scope, account_ref, holder from connection_facts where connection_id = ${id} order by scope, provider_ref`)).rows as { scope: string; account_ref: string; holder: string }[];

describe('US-106 a business connection never reaches a personal account', () => {
  it('FR-233: the notice says whose accounts; a business space reads its business accounts only, a household its personal ones', async () => {
    const b = await business();
    expect(b.notice.holder).toBe('business');
    await sync();
    expect(await factsOf(b.id)).toEqual([
      { scope: 'accounts', account_ref: 'acc-3', holder: 'business' },
      { scope: 'balances', account_ref: 'acc-3', holder: 'business' },
      { scope: 'transactions', account_ref: 'acc-3', holder: 'business' },
    ]);
    const h = await household();
    expect((await notice(h.casa, h.ana)).json().notice.holder).toBe('personal');
  });

  it('AC-22.4: when a personal account comes back for a business connection, the database refuses it — and the whole read with it', async () => {
    const b = await business();
    b.fake.leaky = true; // the provider answers with every account the login sees
    await expect(t.app.get(ConnectionsService).read(b.id)).rejects.toMatchObject({ response: { error: { code: 'connection_separation' } } });
    expect(await sync()).toEqual({ read: 0, facts: 0, refused: 1 });
    expect(await factsOf(b.id)).toEqual([]);
  });

  it('AC-22.4, at the data layer: no fact of the wrong holder or space, and no connection that crosses its space’s kind', async () => {
    const b = await business();
    const insert = (holder: string, spaceId: string) =>
      t.db.execute(sql`insert into connection_facts (space_id, connection_id, provider, scope, provider_ref, account_ref, holder, payload, fetched_at) values (${spaceId}, ${b.id}, 'fake_bank', 'accounts', 'acc-1', 'acc-1', ${holder}, '{}', now())`);
    await expect(insert('personal', b.shop)).rejects.toMatchObject({ cause: { code: 'UF015' } });
    const personal: string = (await request('GET', '/v1/spaces', undefined, b.ana)).json().spaces.find((s: { kind: string }) => s.kind === 'personal').id;
    await expect(insert('business', personal)).rejects.toMatchObject({ cause: { code: 'UF015' } });
    await expect(t.db.execute(sql`update connections set holder = 'personal' where id = ${b.id}`)).rejects.toMatchObject({ cause: { code: 'UF015' } });
    const userId: string = (await request('GET', '/v1/auth/session', undefined, b.ana)).json().user.id;
    await expect(
      t.db.execute(sql`insert into connections (space_id, provider, holder, scopes, status, notice_version, consented_by, consented_at, months, expires_at, created_at) values (${b.shop}, 'fake_bank', 'personal', '["balances"]', 'active', 'v', ${userId}, now(), 12, now() + interval '1 year', now())`),
    ).rejects.toMatchObject({ cause: { code: 'UF015' } });
  });

  it('FR-235, AC-22.5: after disconnecting, the export holds every fact the provider supplied — each labelled with its source, holder, time and how the connection ended', async () => {
    const b = await business();
    await sync();
    t.clock.advance(1 * DAY);
    const cookie = await again('ana@example.com');
    await sync();
    await request('POST', `/v1/spaces/${b.shop}/connections/${b.id}/revoke`, { reason: 'not_needed' }, cookie);
    const files = new Map(unzip((await request('POST', `/v1/spaces/${b.shop}/export`, {}, cookie)).rawPayload, 50_000_000).map((f) => [f.path, f.data]));
    // Day one: account, balance, transaction; day two: the same account (one fact), a new balance and transaction.
    const ndjson = files.get('data/connection_facts.ndjson')!.toString('utf8').trim().split('\n');
    expect(ndjson).toHaveLength(5);
    const lines = files.get('csv/provider_facts.csv')!.toString('utf8').replace(/^\uFEFF/, '').trim().split('\r\n');
    expect(lines[0]).toBe('source,provider,connection_id,connection_status,connection_ended_at,holder,scope,account_ref,provider_ref,fetched_at,fresh_until,data');
    expect(lines).toHaveLength(6);
    for (const line of lines.slice(1)) expect(line).toMatch(new RegExp(`^provider,fake_bank,${b.id},revoked,2026-11-15T15:00:00.000Z,business,(accounts|balances|transactions),acc-3,`));
    expect(lines.filter((l) => l.includes(',2026-11-14T15:00:00.000Z,'))).toHaveLength(3);
    // On its own, too.
    expect((await request('POST', `/v1/spaces/${b.shop}/export/provider_facts.csv`, {}, cookie)).statusCode).toBe(200);
  });
});

const HOUR = 3_600_000;
type Balance = { connectionId: string; account: { ref: string; name: string | null; last4: string | null }; amountMinor: string; asOf: string; fetchedAt: string; freshUntil: string; ageSeconds: number; label: string; connectionStatus: string };
const balancesOf = async (spaceId: string, cookie: string) => (await request('GET', `/v1/spaces/${spaceId}/provider-balances`, undefined, cookie)).json().balances as Balance[];

describe('US-107 how old a balance is', () => {
  it('FR-237: every fact records its provider, its fetch time, and a window for its kind — fixed when fetched', async () => {
    const b = await business();
    await sync();
    const rows = (await t.db.execute(sql`select scope, provider, extract(epoch from fresh_until - fetched_at)::int / 3600 as hours from connection_facts where connection_id = ${b.id} order by scope`)).rows;
    expect(rows).toEqual([
      { scope: 'accounts', provider: 'fake_bank', hours: 720 },
      { scope: 'balances', provider: 'fake_bank', hours: 36 },
      { scope: 'transactions', provider: 'fake_bank', hours: 36 },
    ]);
  });

  it('FR-238, AC-23.1: past its window a balance shows its age and is never verified; a new read makes it current again', async () => {
    const b = await business();
    await sync();
    expect(await balancesOf(b.shop, b.ana)).toEqual([
      expect.objectContaining({
        connectionId: b.id,
        account: { ref: 'acc-3', name: 'Cuenta empresarial', type: 'checking', last4: '3310' },
        amountMinor: '87500000',
        currency: 'DOP',
        asOf: '2026-11-14',
        fetchedAt: '2026-11-14T15:00:00.000Z',
        freshUntil: '2026-11-16T03:00:00.000Z',
        ageSeconds: 0,
        label: 'verified',
      }),
    ]);
    t.clock.advance(37 * HOUR); // no read since
    let [bal] = await balancesOf(b.shop, await again('ana@example.com'));
    expect(bal).toMatchObject({ label: 'stale', ageSeconds: 37 * 3600, fetchedAt: '2026-11-14T15:00:00.000Z' });
    await sync();
    [bal] = await balancesOf(b.shop, await again('ana@example.com'));
    expect(bal).toMatchObject({ label: 'verified', ageSeconds: 0, asOf: '2026-11-16' });
  });

  it('a disconnected bank’s last balance stays listed — and only grows older', async () => {
    const b = await business();
    await sync();
    await request('POST', `/v1/spaces/${b.shop}/connections/${b.id}/revoke`, {}, b.ana);
    t.clock.advance(2 * DAY);
    const [bal] = await balancesOf(b.shop, await again('ana@example.com'));
    expect(bal).toMatchObject({ connectionStatus: 'revoked', label: 'stale', ageSeconds: 2 * 86_400 });
    // Not someone else's to read.
    expect((await request('GET', `/v1/spaces/${b.shop}/provider-balances`, undefined, await signedIn('luis@example.com'))).statusCode).toBe(403);
  });

  it('the line is drawn at the window’s end: from that instant on, stale', () => {
    const fact = { fetchedAt: '2026-11-14T15:00:00Z', freshUntil: '2026-11-16T03:00:00Z' };
    expect(freshnessOf(fact, new Date('2026-11-16T02:59:59Z')).label).toBe('verified');
    expect(freshnessOf(fact, new Date('2026-11-16T03:00:00Z'))).toEqual({ label: 'stale', ageSeconds: 36 * 3600 });
  });
});
