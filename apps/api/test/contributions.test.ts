import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { journalEntries, Role, users } from '../src/db/schema';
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
const freshKey = () => `contributions-test-${++keys}-0000`;

function request(method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown, cookie?: string, key?: string) {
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

async function join(ownerCookie: string, spaceId: string, email: string, role: Role, memberCookie: string) {
  await request('POST', `/v1/spaces/${spaceId}/invitations`, { email, role }, ownerCookie);
  const job = t.mail.jobs.at(-1);
  if (job?.kind !== 'space-invitation') throw new Error('no invitation email');
  const res = await request('POST', '/v1/invitations/accept', { token: new URL(job.acceptUrl).searchParams.get('token') }, memberCookie);
  if (res.statusCode !== 200) throw new Error(`accept failed: ${res.body}`);
}

type Acc = { id: string; templateKey: string | null; name: string | null; type: string; balanceMinor: string; isGroup: boolean; visibility: string };

async function household() {
  const ana = await signedIn('ana@example.com');
  const luis = await signedIn('luis@example.com');
  const casa: string = (await request('POST', '/v1/spaces', { kind: 'household', name: 'Casa' }, ana)).json().space.id;
  await join(ana, casa, 'luis@example.com', 'contributor', luis);
  const list = async (who: string): Promise<Acc[]> => (await request('GET', `/v1/spaces/${casa}/accounts`, undefined, who)).json().accounts;
  const ids = Object.fromEntries((await list(ana)).filter((a) => a.templateKey).map((a) => [a.templateKey, a.id])) as Record<string, string>;
  const luisId = (await t.db.select().from(users).where(eq(users.email, 'luis@example.com')))[0]!.id;
  const anaId = (await t.db.select().from(users).where(eq(users.email, 'ana@example.com')))[0]!.id;
  await request('PUT', `/v1/spaces/${casa}/accounts/${ids.household_bank}/sharing`, { visibility: 'space' }, ana);
  const contribute = (who: string, body: Record<string, unknown>, key = freshKey()) =>
    request('POST', `/v1/spaces/${casa}/contributions`, { toAccountId: ids.household_bank, amountMinor: '1500000', contributedOn: '2026-11-01', ...body }, who, key);
  const month = async (who: string, m = '2026-11') => (await request('GET', `/v1/spaces/${casa}/contributions?month=${m}`, undefined, who)).json();
  const balance = async (who: string, id: string) => (await list(who)).find((a) => a.id === id)!.balanceMinor;
  const income = async (who: string) => (await request('GET', `/v1/spaces/${casa}/income/months`, undefined, who)).body;
  return { ana, luis, casa, ids, luisId, anaId, list, contribute, month, balance, income };
}

// The test clock reads 2026-11-14.
describe('US-036 contributions from several members, never the household\u2019s income', () => {
  it('FR-073: Ana and Luis each put money in; the household\u2019s account holds it, and its income does not move', async () => {
    const h = await household();
    const incomeBefore = await h.income(h.ana);
    expect((await h.contribute(h.ana, {})).statusCode).toBe(201);
    const luis = await h.contribute(h.luis, { amountMinor: '1000000', note: 'Mi parte de noviembre' });
    expect(luis.json().contribution).toMatchObject({ memberUserId: h.luisId, email: 'luis@example.com', amountMinor: '1000000', fromAccountId: null, note: 'Mi parte de noviembre' });
    expect(await h.balance(h.ana, h.ids.household_bank!)).toBe('2500000');
    // Not income — not in the income view, and no income account moved.
    expect(await h.income(h.ana)).toBe(incomeBefore);
    expect((await h.list(h.ana)).filter((a) => a.type === 'income').every((a) => a.balanceMinor === '0')).toBe(true);
    // Each member's money is theirs on record: "Aportes de …", equity everyone sees.
    const equity = (await h.list(h.luis)).filter((a) => a.name?.startsWith('Aportes de'));
    expect(equity.map((a) => [a.name, a.type, a.balanceMinor, a.visibility]).sort()).toEqual([
      ['Aportes de ana@example.com', 'equity', '1500000', 'space'],
      ['Aportes de luis@example.com', 'equity', '1000000', 'space'],
    ]);
    const m = await h.month(h.luis);
    expect(m).toMatchObject({ month: '2026-11', totalMinor: '2500000' });
    expect(m.members).toEqual([
      { userId: h.anaId, email: 'ana@example.com', former: false, monthMinor: '1500000', allTimeMinor: '1500000' },
      { userId: h.luisId, email: 'luis@example.com', former: false, monthMinor: '1000000', allTimeMinor: '1000000' },
    ]);
    expect(m.contributions).toHaveLength(2);
  });

  it('from a member\u2019s own shared account it is a transfer between household accounts', async () => {
    const h = await household();
    const mine = (await request('POST', `/v1/spaces/${h.casa}/accounts`, { kind: 'bank', name: 'Cuenta de Luis', openingBalanceMinor: '3000000' }, h.luis, freshKey())).json().account;
    // While private, the household could not see the money leave it: refused.
    expect((await h.contribute(h.luis, { fromAccountId: mine.id })).json().error.code).toBe('account_not_shared');
    await request('PUT', `/v1/spaces/${h.casa}/accounts/${mine.id}/sharing`, { visibility: 'space' }, h.luis);
    const res = await h.contribute(h.luis, { fromAccountId: mine.id, amountMinor: '800000' });
    expect(res.statusCode).toBe(201);
    expect(res.json().contribution.fromAccountId).toBe(mine.id);
    expect(await h.balance(h.ana, mine.id)).toBe('2200000');
    expect(await h.balance(h.ana, h.ids.household_bank!)).toBe('800000');
    const [entry] = await t.db.select().from(journalEntries).where(eq(journalEntries.description, 'Aporte de luis@example.com'));
    expect(entry!.isTransfer).toBe(true);
    // Only Luis moves money out of Luis's account.
    expect((await h.contribute(h.ana, { memberUserId: h.luisId, fromAccountId: mine.id })).json().error.code).toBe('not_account_owner');
    expect((await h.contribute(h.ana, { fromAccountId: mine.id })).json().error.code).toBe('not_own_account');
  });

  it('can be recorded for another member when the money came from outside the books', async () => {
    const h = await household();
    const res = await h.contribute(h.ana, { memberUserId: h.luisId, amountMinor: '500000' });
    expect(res.json().contribution).toMatchObject({ memberUserId: h.luisId, amountMinor: '500000' });
    await signedIn('pedro@example.com');
    const pedro = (await t.db.select().from(users).where(eq(users.email, 'pedro@example.com')))[0]!.id;
    expect((await h.contribute(h.ana, { memberUserId: pedro })).json().error.code).toBe('not_a_member');
  });

  it('goes into money the whole household shares, today or before, once per key', async () => {
    const h = await household();
    expect((await h.contribute(h.ana, { toAccountId: h.ids.cash })).json().error.code).toBe('account_not_shared');
    expect((await h.contribute(h.ana, { toAccountId: h.ids.food })).json().error.code).toBe('account_not_money');
    expect((await h.contribute(h.ana, { contributedOn: '2026-11-20' })).json().error.code).toBe('date_in_future');
    const key = freshKey();
    await h.contribute(h.ana, {}, key);
    expect((await h.contribute(h.ana, {}, key)).statusCode).toBe(201);
    expect((await h.month(h.ana)).contributions).toHaveLength(1);
    expect((await h.contribute(h.ana, { amountMinor: '1' }, key)).json().error.code).toBe('idempotency_key_reused');
    const colmado: string = (await request('POST', '/v1/spaces', { kind: 'business', name: 'Colmado' }, h.ana)).json().space.id;
    expect((await request('POST', `/v1/spaces/${colmado}/contributions`, { toAccountId: h.ids.household_bank, amountMinor: '1' }, h.ana, freshKey())).json().error.code).toBe('household_only');
  });

  it('a month counts only its own; all-time totals keep the rest', async () => {
    const h = await household();
    await h.contribute(h.ana, { contributedOn: '2026-10-15', amountMinor: '700000' });
    await h.contribute(h.ana, {});
    const nov = await h.month(h.ana);
    expect(nov.members[0]).toMatchObject({ monthMinor: '1500000', allTimeMinor: '2200000' });
    expect((await h.month(h.ana, '2026-10')).totalMinor).toBe('700000');
  });
});
