import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { ConnectionProviders, FakeConnectionProviders } from '../src/connections/connection-provider';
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
  const confirm = (lineId: string, body: Record<string, unknown>) => request('POST', `/v1/spaces/${shop}/statement-lines/${lineId}/confirm`, body, ana);
  const entries = async () => ((await t.db.execute(sql`select count(*)::int as n from journal_entries where space_id = ${shop}`)).rows[0] as { n: number }).n;
  await sync();
  return { ana, shop, id, ids, fake, link, lines, confirm, entries };
}

type StatementLine = { id: string; postedOn: string; description: string; reference: string; amountMinor: string; state: string; entryId: string | null; proposal: { entryId: string } | null; provider: { factId: string; provider: string; providerRef: string; part: string } | null };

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
    const settlement = (await b.lines()).filter((l) => l.description.includes('LIQUIDACION TARJETAS'));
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
