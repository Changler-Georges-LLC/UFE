import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { ConnectionProviders, FakeConnectionProviders } from '../src/connections/connection-provider';
import { counterpartyOf, ReconciliationService } from '../src/business/reconciliation.service';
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

function request(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown, cookie?: string, headers: Record<string, string> = {}) {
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


const notice = (spaceId: string, cookie: string, query: string) => request('GET', `/v1/spaces/${spaceId}/connections/notice?${query}`, undefined, cookie);
const sync = async () => (await request('POST', '/v1/internal/connections/sync', undefined, undefined, { 'x-internal-token': TOKEN })).json() as { read: number; facts: number; refused: number };

/** Ana's business, connected to its bank for accounts, balances and transactions, and read once (the 14th). */
async function business() {
  const ana = await signedIn('ana@example.com');
  const shop: string = (await request('POST', '/v1/spaces', { kind: 'business', name: 'Colmado Ana' }, ana)).json().space.id;
  const n = (await notice(shop, ana, 'provider=fake_bank&scopes=accounts,balances,transactions')).json().notice;
  const id: string = (await request('POST', `/v1/spaces/${shop}/connections`, { provider: 'fake_bank', scopes: ['accounts', 'balances', 'transactions'], accepted: true, noticeVersion: n.version }, ana)).json().connection.id;
  const accounts = (await request('GET', `/v1/spaces/${shop}/accounts`, undefined, ana)).json().accounts as { id: string; templateKey: string | null }[];
  const ids = Object.fromEntries(accounts.filter((a) => a.templateKey).map((a) => [a.templateKey, a.id])) as Record<string, string>;
  const fake = t.app.get(ConnectionProviders) as FakeConnectionProviders;
  const link = (ref = 'acc-3', accountId = ids.bank!) => request('PUT', `/v1/spaces/${shop}/connections/${id}/links/${ref}`, { accountId }, ana);
  const lines = async () => (await request('GET', `/v1/spaces/${shop}/statement-lines?accountId=${ids.bank}`, undefined, ana)).json().lines as StatementLine[];
  const feed = async () => (await request('GET', `/v1/spaces/${shop}/statement-lines?accountId=${ids.bank}`, undefined, ana)).json().feed as Feed;
  const confirm = (lineId: string, body: Record<string, unknown>) => request('POST', `/v1/spaces/${shop}/statement-lines/${lineId}/confirm`, body, ana);
  const entries = async () => ((await t.db.execute(sql`select count(*)::int as n from journal_entries where space_id = ${shop}`)).rows[0] as { n: number }).n;
  await sync();
  return { ana, shop, id, ids, fake, link, lines, feed, confirm, entries };
}

type Feed = {
  holds: { factId: string; provider: string; date: string; amountMinor: string; description: string; ageDays: number }[];
  queue: { count: number; oldestDays: number | null };
  sources: { connectionId: string; accountRef: string; provider: string; lastReadAt: string | null; unavailable: { since: string; reason: string } | null }[];
};
type StatementLine = { ageDays: number | null; id: string; postedOn: string; description: string; reference: string; amountMinor: string; state: string; entryId: string | null; proposal: { entryId: string } | null; provider: { factId: string; provider: string; providerRef: string; part: string } | null };

// The test clock reads 2026-11-14.
describe('US-109 bank movements proposed against the entries, never posted', () => {
  it('FR-244, AC-24.1: what the bank sends becomes proposals on the linked account — and no entry', async () => {
    const b = await business();
    expect(await b.lines()).toEqual([]);
    const before = await b.entries();
    expect((await b.link()).statusCode).toBe(204);
    const fed = await b.lines();
    expect(fed).toMatchObject([{ postedOn: '2026-11-14', description: 'DEPOSITO CLIENTE', amountMinor: '2300000', state: 'unmatched', entryId: null, provider: { provider: 'fake_bank', part: 'movement' } }]);
    // A week of daily reads: one more proposal a day, still not one entry.
    for (let d = 0; d < 7; d++) {
      t.clock.advance(86_400_000);
      await sync();
    }
    const week = await b.lines();
    expect(week).toHaveLength(8);
    expect(week.every((l) => l.state === 'unmatched' && l.provider?.provider === 'fake_bank')).toBe(true);
    expect(await b.entries()).toBe(before);
  });

  it('FR-245, AC-24.3: the same provider transaction read twice, or sent again under another reference, is one proposal', async () => {
    const b = await business();
    await b.link();
    await sync();
    await sync();
    b.fake.refSuffix = '-again';
    await sync();
    expect(await b.lines()).toHaveLength(1);
    // Linking again feeds nothing new either.
    await b.link();
    expect(await b.lines()).toHaveLength(1);
  });

  it('AC-24.2: a confirmed proposal posts one entry that links to the provider transaction; a matching entry already in the books is proposed instead', async () => {
    const b = await business();
    await b.link();
    const [deposit] = await b.lines();
    const before = await b.entries();
    const res = await b.confirm(deposit!.id, { counterAccountId: b.ids.sales });
    expect(res.statusCode).toBe(200);
    const line = res.json().line as StatementLine;
    expect(line).toMatchObject({ state: 'recorded', provider: { factId: deposit!.provider!.factId } });
    expect(await b.entries()).toBe(before + 1);
    const [entry] = (await t.db.execute(sql`select e.id, sl.fact_id from journal_entries e join statement_lines sl on sl.entry_id = e.id where e.id = ${line.entryId}`)).rows as { id: string; fact_id: string }[];
    expect(entry!.fact_id).toBe(deposit!.provider!.factId);

    // The next day's deposit is already in the books: it is proposed, and confirming it posts nothing.
    const posted = await request(
      'POST',
      `/v1/spaces/${b.shop}/entries`,
      { date: '2026-11-15', description: 'Depósito de cliente', lines: [{ accountId: b.ids.bank, direction: 'debit', amountMinor: '2300000' }, { accountId: b.ids.sales, direction: 'credit', amountMinor: '2300000' }] },
      b.ana,
      { 'idempotency-key': 'feed-deposit-0001' },
    );
    expect(posted.statusCode).toBe(201);
    t.clock.advance(86_400_000);
    await sync();
    const next = (await b.lines()).find((l) => l.postedOn === '2026-11-15')!;
    expect(next.proposal?.entryId).toBe(posted.json().entry.id);
    const count = await b.entries();
    expect((await b.confirm(next.id, { entryId: next.proposal!.entryId })).json().line).toMatchObject({ state: 'matched', entryId: posted.json().entry.id });
    expect(await b.entries()).toBe(count);
  });

  it('FR-250, AC-24.6: a fee the provider netted is its own line beside the full payment', async () => {
    const b = await business();
    b.fake.settlementFeeMinor = '30000';
    t.clock.advance(86_400_000);
    await sync();
    await b.link();
    // The read covers the 14th and the 15th; the 15th's settlement is the one looked at.
    const settlement = (await b.lines()).filter((l) => l.description.includes('LIQUIDACION TARJETAS') && l.postedOn === '2026-11-15');
    expect(settlement.map((l) => [l.amountMinor, l.provider!.part])).toEqual([
      ['1000000', 'movement'],
      ['-30000', 'fee'],
    ]);
    expect(settlement[0]!.provider!.factId).toBe(settlement[1]!.provider!.factId);
    const fee = settlement[1]!;
    expect((await b.confirm(fee.id, { counterAccountId: b.ids.bank_fees })).json().line.state).toBe('recorded');
  });

  it('feeds only a business’s books, and only what the link stands for', async () => {
    const b = await business();
    expect((await b.link('acc-3', b.ids.bank)).statusCode).toBe(204);
    const all = (await t.db.execute(sql`select count(*)::int as n from statement_lines`)).rows;
    expect(all).toEqual([{ n: 1 }]);
  });
});

describe('US-110 a wrong match remembered', () => {
  async function withDeposit(b: Awaited<ReturnType<typeof business>>, date: string, key: string, description = 'Otro depósito') {
    const res = await request(
      'POST',
      `/v1/spaces/${b.shop}/entries`,
      { date, description, lines: [{ accountId: b.ids.bank, direction: 'debit', amountMinor: '2300000' }, { accountId: b.ids.sales, direction: 'credit', amountMinor: '2300000' }] },
      b.ana,
      { 'idempotency-key': key },
    );
    expect(res.statusCode).toBe(201);
    return res.json().entry.id as string;
  }
  const reject = (b: { shop: string; ana: string }, lineId: string, entryId: string) => request('POST', `/v1/spaces/${b.shop}/statement-lines/${lineId}/reject`, { entryId }, b.ana);

  it('reads one counterparty from descriptions that differ only in accents, case, digits and punctuation', () => {
    expect(counterpartyOf('Depósito cliente #0042')).toBe('DEPOSITO CLIENTE');
    expect(counterpartyOf('DEPOSITO  CLIENTE 0043')).toBe('DEPOSITO CLIENTE');
    expect(counterpartyOf('0042')).toBe('0042');
  });

  it('FR-248, AC-24.4: a rejected proposal is not made again — not for that movement, nor the next from the same counterparty', async () => {
    const b = await business();
    const wrong = await withDeposit(b, '2026-11-14', 'feed-wrong-0001');
    await b.link();
    const [first] = await b.lines();
    expect(first!.proposal?.entryId).toBe(wrong);
    const res = await reject(b, first!.id, wrong);
    expect(res.statusCode).toBe(200);
    expect(res.json().line).toMatchObject({ state: 'unmatched', proposal: null });

    t.clock.advance(86_400_000);
    await sync();
    const next = (await b.lines()).find((l) => l.postedOn === '2026-11-15')!;
    expect(next.description).toBe('DEPOSITO CLIENTE');
    expect(next.proposal).toBeNull();
    // Another entry of the amount is proposed in its place (to the earliest movement waiting), never the rejected one.
    const right = await withDeposit(b, '2026-11-15', 'feed-right-0001');
    const now = await b.lines();
    expect(now.map((l) => l.proposal?.entryId ?? null)).toEqual([right, null]);

    // Another counterparty is not bound by it: the entry may still be its.
    const other = await request('POST', `/v1/spaces/${b.shop}/statement-lines`, { accountId: b.ids.bank, postedOn: '2026-11-14', description: 'TRANSFERENCIA JUAN', amountMinor: '2300000' }, b.ana);
    expect(other.json().line.proposal?.entryId).toBe(wrong);
  });

  it('FR-251: a match that proved wrong is undone as a link — the entry stays, the movement waits again, and the pair is remembered', async () => {
    const b = await business();
    const entry = await withDeposit(b, '2026-11-14', 'feed-undo-0001');
    await b.link();
    const [line] = await b.lines();
    expect((await b.confirm(line!.id, { entryId: entry })).json().line.state).toBe('matched');
    const undone = await request('POST', `/v1/spaces/${b.shop}/statement-lines/${line!.id}/unmatch`, undefined, b.ana);
    expect(undone.json().line).toMatchObject({ state: 'unmatched', entryId: null, proposal: null });
    expect((await t.db.execute(sql`select count(*)::int as n from journal_entries where id = ${entry}`)).rows).toEqual([{ n: 1 }]);
    const kept = (await t.db.execute(sql`select counterparty, kind from statement_match_rejections`)).rows;
    expect(kept).toEqual([{ counterparty: 'DEPOSITO CLIENTE', kind: 'undone' }]);
    await expect(t.db.execute(sql`delete from statement_match_rejections`)).rejects.toThrow();
  });

  it('refuses to reject on a movement already confirmed, or an entry of another space', async () => {
    const b = await business();
    const entry = await withDeposit(b, '2026-11-14', 'feed-confirmed-0001');
    await b.link();
    const [line] = await b.lines();
    expect((await reject(b, line!.id, '00000000-0000-4000-8000-000000000000')).statusCode).toBe(404);
    await b.confirm(line!.id, { entryId: entry });
    const res = await reject(b, line!.id, entry);
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('statement_line_confirmed');
  });
});

describe('US-111 unmatched movements stay in view', () => {
  it('FR-247, AC-24.5: a movement still unmatched after 30 days is there, with its age', async () => {
    const b = await business();
    await b.link();
    t.clock.advance(30 * 86_400_000);
    // Thirty days on, the trial has ended (402 on the routes): the service is asked directly — what the queue holds does not depend on billing.
    const svc = t.app.get(ReconciliationService);
    const [user] = (await t.db.execute(sql`select id from users where email = 'ana@example.com'`)).rows as { id: string }[];
    const lines = await svc.lines(user!.id, b.shop, b.ids.bank!);
    expect(lines).toMatchObject([{ postedOn: '2026-11-14', state: 'unmatched', ageDays: 30 }]);
    expect((await svc.feed(user!.id, b.shop, b.ids.bank!)).queue).toEqual({ count: 1, oldestDays: 30 });
  });

  it('FR-246: a pending authorisation is a hold — shown apart, never a movement to confirm — until the bank posts it', async () => {
    const b = await business();
    await b.link();
    b.fake.pendingHoldMinor = '450000';
    t.clock.advance(86_400_000);
    await sync();
    expect((await b.lines()).map((l) => l.description)).not.toContain('AUTORIZACION POS FERRETERIA');
    expect((await b.feed()).holds).toMatchObject([{ provider: 'fake_bank', date: '2026-11-15', amountMinor: '-450000', description: 'AUTORIZACION POS FERRETERIA', ageDays: 0 }]);

    b.fake.settledHoldRef = 'hold-2026-11-15-1';
    t.clock.advance(86_400_000);
    await sync();
    expect((await b.feed()).holds).toEqual([]);
    expect((await b.lines()).find((l) => l.description === 'COMPRA POS FERRETERIA')).toMatchObject({ amountMinor: '-450000', state: 'unmatched', provider: { part: 'movement' } });
  });

  it('FR-249: each read starts seven days before the last good one — days missed are filled, days held are not repeated', async () => {
    const b = await business();
    await b.link();
    t.clock.advance(3 * 86_400_000);
    await sync();
    expect((await b.lines()).map((l) => l.postedOn)).toEqual(['2026-11-14', '2026-11-15', '2026-11-16', '2026-11-17']);
    await sync();
    expect(await b.lines()).toHaveLength(4);
    const [c] = (await t.db.execute(sql`select synced_through from connections where id = ${b.id}`)).rows as { synced_through: string }[];
    expect(new Date(c!.synced_through).toISOString().slice(0, 10)).toBe('2026-11-17');
  });

  it('FR-252: an account the bank cannot read is reported for that account — the connection stays live, and the report clears on the next good read', async () => {
    const b = await business();
    await b.link();
    const before = (await b.feed()).sources;
    expect(before).toMatchObject([{ provider: 'fake_bank', accountRef: 'acc-3', unavailable: null }]);
    expect(before[0]!.lastReadAt).not.toBeNull();

    b.fake.unavailableAccounts = ['acc-3'];
    t.clock.advance(86_400_000);
    expect((await sync()).refused).toBe(0);
    const down = (await b.feed()).sources[0]!;
    expect(down).toMatchObject({ lastReadAt: before[0]!.lastReadAt, unavailable: { reason: 'provider_timeout' } });
    const [conn] = (await t.db.execute(sql`select status from connections where id = ${b.id}`)).rows as { status: string }[];
    expect(conn!.status).toBe('active');

    b.fake.unavailableAccounts = [];
    t.clock.advance(86_400_000);
    await sync();
    expect((await b.feed()).sources[0]!.unavailable).toBeNull();
    // The missed day came in with the overlap.
    expect((await b.lines()).map((l) => l.postedOn)).toEqual(['2026-11-14', '2026-11-15', '2026-11-16']);
  });
});

describe('E24 a restored copy', () => {
  it('keeps the movements a bank brought, without the provider facts that never travel', async () => {
    const b = await business();
    await b.link();
    b.fake.unavailableAccounts = ['acc-3'];
    t.clock.advance(86_400_000);
    await sync();
    const archive = (await request('POST', `/v1/spaces/${b.shop}/export`, {}, b.ana)).rawPayload;
    const res = await t.app.inject({ method: 'POST', url: '/v1/restore', payload: archive, headers: { cookie: `${SESSION_COOKIE}=${b.ana}`, 'content-type': 'application/zip' } });
    expect(res.statusCode).toBe(201);
    const restored: string = res.json().spaces[0].id;
    const rows = (await t.db.execute(sql`select description, amount_minor::text as amount, fact_id, provider_part from statement_lines where space_id = ${restored}`)).rows;
    expect(rows).toEqual([{ description: 'DEPOSITO CLIENTE', amount: '2300000', fact_id: null, provider_part: null }]);
  });
});
