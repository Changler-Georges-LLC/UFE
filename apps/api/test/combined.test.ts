import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { accounts, journalEntries, journalLines } from '../src/db/schema';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { createTestApp, TestApp } from './test-app';

const PASSWORD = 'clave-segura-2026';

let t: TestApp;

beforeEach(async () => {
  t = await createTestApp();
});
afterEach(async () => {
  await t.close();
});

let keys = 0;
const freshKey = () => `combined-test-${++keys}-0000`;

function request(method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, payload?: unknown, cookie?: string, key?: string) {
  return t.app.inject({
    method,
    url,
    ...(payload === undefined ? {} : { payload: payload as object }),
    headers: {
      ...(cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {}),
      ...(key ? { 'idempotency-key': key } : {}),
    },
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



type Acc = { id: string; templateKey: string | null };
type Combined = {
  household: { spaces: { spaceId: string; netMinor: string }[]; assetsMinor: string; liabilitiesMinor: string; netMinor: string };
  business: { spaces: { spaceId: string; netMinor: string }[]; assetsMinor: string; liabilitiesMinor: string; netMinor: string };
  eliminations: { items: { description: string; householdMinor: string; businessMinor: string; eliminatedMinor: string; differenceMinor: string }[]; totalMinor: string };
  combined: { assetsMinor: string; liabilitiesMinor: string; netMinor: string };
  between: { businessSpaceId: string; drawnMinor: string; putInMinor: string }[];
  costToHouseholdMinor: string;
};

async function owner(email = 'familia@example.com') {
  const cookie = await signedIn(email);
  const personal: string = (await request('GET', '/v1/spaces', undefined, cookie)).json().spaces[0].id;
  const shop: string = (await request('POST', '/v1/spaces', { kind: 'business', name: 'Colmado Familiar' }, cookie)).json().space.id;
  const ids = async (space: string) =>
    Object.fromEntries(((await request('GET', `/v1/spaces/${space}/accounts`, undefined, cookie)).json().accounts as Acc[]).filter((a) => a.templateKey).map((a) => [a.templateKey, a.id])) as Record<string, string>;
  const p = await ids(personal);
  const b = await ids(shop);
  const entry = async (space: string, date: string, debit: string, credit: string, amountMinor: string) => {
    const res = await request('POST', `/v1/spaces/${space}/entries`, { date, description: 'Movimiento', lines: [{ accountId: debit, direction: 'debit', amountMinor }, { accountId: credit, direction: 'credit', amountMinor }] }, cookie, freshKey());
    if (res.statusCode !== 201) throw new Error(res.body);
  };
  await entry(personal, '2026-01-05', p.bank!, p.opening_balance!, '10000000');
  // The owner put RD$500,000 into the shop in March, and drew RD$50,000 out in October — recorded on both sides.
  await entry(shop, '2026-03-01', b.cash_register!, b.owner_capital!, '50000000');
  await entry(shop, '2026-10-01', b.owner_drawings!, b.bank!, '5000000');
  await entry(personal, '2026-10-01', p.bank!, p.other_income!, '5000000');
  const view = async (q = ''): Promise<Combined> => (await request('GET', `/v1/me/combined${q}`, undefined, cookie)).json();
  const count = async () => ((await t.db.execute(sql`select count(*)::int as n from journal_entries`)).rows[0] as { n: number }).n;
  return { cookie, personal, shop, p, b, entry, view, count };
}

// The test clock reads 2026-11-14.
describe('US-128 the household and the business together', () => {
  it('FR-300: never one number — the household, the business and the eliminations, each its own figure', async () => {
    const o = await owner();
    const v = await o.view();
    expect(v.household).toMatchObject({ netMinor: '15000000' });
    expect(v.business).toMatchObject({ netMinor: '45000000' });
    expect(v.eliminations).toEqual({ items: [], totalMinor: '0' });
    expect(v.combined.netMinor).toBe('60000000');
  });

  it('AC-30.1: a drawing appears once — read from the business, not counted again as household income', async () => {
    const o = await owner();
    const v = await o.view();
    expect(v.between).toEqual([{ businessSpaceId: o.shop, name: 'Colmado Familiar', drawnMinor: '5000000', putInMinor: '50000000' }]);
    expect(v.costToHouseholdMinor).toBe('45000000');
    // The combined figure is not the sum of income here and drawings there: it is each side's position, once.
    expect(BigInt(v.combined.netMinor)).toBe(BigInt(v.household.netMinor) + BigInt(v.business.netMinor));
  });

  it('FR-300: a declared claim between them is set aside on both sides — the net is unchanged, the totals are not inflated', async () => {
    const o = await owner();
    const loan = (await request('POST', `/v1/spaces/${o.personal}/accounts`, { kind: 'savings', name: 'Préstamo al colmado' }, o.cookie, freshKey())).json().account.id;
    await o.entry(o.personal, '2026-11-01', loan, o.p.bank!, '2000000');
    await o.entry(o.shop, '2026-11-01', o.b.bank!, o.b.loans!, '2000000');
    const before = await o.view();
    const after = (await request('POST', '/v1/me/combined/links', { householdAccountId: loan, businessAccountId: o.b.loans, description: 'Préstamo de la familia al colmado' }, o.cookie)).json() as Combined;
    expect(after.eliminations.items).toEqual([expect.objectContaining({ householdMinor: '2000000', businessMinor: '2000000', eliminatedMinor: '2000000', differenceMinor: '0' })]);
    expect(BigInt(before.combined.assetsMinor) - BigInt(after.combined.assetsMinor)).toBe(2000000n);
    expect(BigInt(before.combined.liabilitiesMinor) - BigInt(after.combined.liabilitiesMinor)).toBe(2000000n);
    expect(after.combined.netMinor).toBe(before.combined.netMinor);
    expect((await request('POST', '/v1/me/combined/links', { householdAccountId: loan, businessAccountId: o.p.bank, description: 'Mal' }, o.cookie)).json().error.code).toBe('link_sides');
  });

  it('AC-30.2: someone who cannot read the business sees no trace of it — not even a count', async () => {
    const o = await owner();
    const other = await signedIn('otro.familiar@example.com');
    const text = (await request('GET', '/v1/me/combined', undefined, other)).body;
    const v = JSON.parse(text) as Combined;
    expect(v.business).toEqual({ spaces: [], assetsMinor: '0', liabilitiesMinor: '0', netMinor: '0' });
    expect(text).not.toContain(o.shop);
    expect(text).not.toContain('Colmado');
    expect((await request('POST', '/v1/me/combined/links', { householdAccountId: o.p.bank, businessAccountId: o.b.loans, description: 'X' }, other)).json().error.code).toBe('account_not_found');
  });

  it('FR-301, FR-299: viewing and linking move no money and store no combined figure', async () => {
    const o = await owner();
    const n = await o.count();
    await o.view();
    await request('POST', '/v1/me/combined/links', { householdAccountId: o.p.bank, businessAccountId: o.b.loans, description: 'Vínculo' }, o.cookie);
    await o.view('?asOf=2026-10-31&from=2026-10-01');
    expect(await o.count()).toBe(n);
    const cols = (await t.db.execute(sql`select column_name from information_schema.columns where table_name = 'combined_links'`)).rows.map((r) => (r as { column_name: string }).column_name);
    expect(cols).not.toContain('space_id');
    expect(cols.some((c) => c.includes('minor'))).toBe(false);
  });
});
