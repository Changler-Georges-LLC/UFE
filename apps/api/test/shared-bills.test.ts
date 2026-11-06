import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { type Role, users } from '../src/db/schema';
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
const freshKey = () => `shared-bills-test-${++keys}-0000`;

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

type Acc = { id: string; templateKey: string | null; name: string | null; type: string; balanceMinor: string; isGroup: boolean };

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
  await request(
    'POST',
    `/v1/spaces/${casa}/entries`,
    { date: '2026-11-01', description: 'Aporte', lines: [{ accountId: ids.household_bank, direction: 'debit', amountMinor: '5000000' }, { accountId: ids.opening_balance, direction: 'credit', amountMinor: '5000000' }] },
    ana,
    freshKey(),
  );
  const bill = (who: string, body: Record<string, unknown> = {}) =>
    request('POST', `/v1/spaces/${casa}/obligations`, { kind: 'recurring_bill', payee: 'Edesur', amountMinor: '300000', cadence: 'monthly', dayOfMonth: 15, startsOn: '2026-11-15', categoryAccountId: ids.utilities, ...body }, who, freshKey());
  const obligations = async (who: string) => (await request('GET', `/v1/spaces/${casa}/obligations`, undefined, who)).json().obligations as { id: string; payee: string; shares: { memberUserId: string; shareBps: number }[] }[];
  const pay = (who: string, id: string, date = '2026-11-15') =>
    request('POST', `/v1/spaces/${casa}/obligations/${id}/instances/${date}/pay`, { paymentAccountId: ids.household_bank, paidOn: '2026-11-14' }, who, freshKey());
  const spending = async (who: string) =>
    ((await request('GET', `/v1/spaces/${casa}/spending/by-category?month=2026-11`, undefined, who)).json().categories as { accountId: string; spentMinor: string }[] | undefined) ?? [];
  const balanceByName = async (who: string, name: string) => (await list(who)).find((a) => a.name === name)?.balanceMinor;
  const balance = async (who: string, id: string) => (await list(who)).find((a) => a.id === id)!.balanceMinor;
  const shares = (who: string, id: string, list: { memberUserId: string; shareBps: number }[]) => request('PUT', `/v1/spaces/${casa}/obligations/${id}/shares`, { shares: list }, who);
  const owed = async (who: string) => (await request('GET', `/v1/spaces/${casa}/member-shares`, undefined, who)).json().members as { userId: string; owedMinor: string }[];
  return { ana, luis, casa, ids, luisId, anaId, list, bill, obligations, pay, spending, balance, balanceByName, shares, owed };
}

// The test clock reads 2026-11-14.
describe('US-039 the same shared bill, recorded by two members, is one', () => {
  it('AC-07.5: both record the RD$3,000 electricity — one obligation, two shares, and spending rises by RD$3,000', async () => {
    const h = await household();
    const first = (await h.bill(h.ana)).json().obligation;
    expect(first.shares).toEqual([expect.objectContaining({ memberUserId: h.anaId, shareBps: 10000 })]);
    const second = await h.bill(h.luis, { payee: ' edesur ', startsOn: '2026-11-14', dayOfMonth: 14 });
    expect(second.statusCode).toBe(201);
    expect(second.json().obligation).toMatchObject({ id: first.id, merged: true });
    expect(second.json().obligation.shares.map((s: { memberUserId: string; shareBps: number }) => [s.memberUserId, s.shareBps])).toEqual([
      [h.anaId, 5000],
      [h.luisId, 5000],
    ]);
    expect((await h.obligations(h.ana)).filter((o) => o.payee.trim().toLowerCase() === 'edesur')).toHaveLength(1);
    // Paid once by the household: spending rises by RD$3,000, and each member owes their half.
    expect((await h.pay(h.luis, first.id)).statusCode).toBe(200);
    expect(await h.balance(h.ana, h.ids.utilities!)).toBe('300000');
    expect(await h.balance(h.ana, h.ids.household_bank!)).toBe('4700000');
    expect(await h.balanceByName(h.ana, 'ana@example.com debe al hogar')).toBe('150000');
    expect(await h.balanceByName(h.ana, 'luis@example.com debe al hogar')).toBe('150000');
  });

  it('AC-07.6: shared 60/40 — household spending counts it once, each member carries their share as a receivable', async () => {
    const h = await household();
    const edesur = (await h.bill(h.ana)).json().obligation;
    await h.bill(h.luis);
    const set = await h.shares(h.ana, edesur.id, [
      { memberUserId: h.anaId, shareBps: 6000 },
      { memberUserId: h.luisId, shareBps: 4000 },
    ]);
    expect(set.statusCode).toBe(200);
    await h.pay(h.ana, edesur.id);
    expect(await h.balance(h.ana, h.ids.utilities!)).toBe('300000');
    expect(await h.balanceByName(h.luis, 'ana@example.com debe al hogar')).toBe('180000');
    expect(await h.balanceByName(h.luis, 'luis@example.com debe al hogar')).toBe('120000');
    // The other side is each member's contribution — equity, never income.
    expect(await h.balanceByName(h.ana, 'Aportes de ana@example.com')).toBe('180000');
    expect((await h.list(h.ana)).filter((a) => a.type === 'income').every((a) => a.balanceMinor === '0')).toBe(true);
    expect((await h.owed(h.ana)).map((m) => [m.userId, m.owedMinor])).toEqual([
      [h.anaId, '180000'],
      [h.luisId, '120000'],
    ]);
  });

  it('a member pays their share in: household money rises, what they owe clears, and no income appears', async () => {
    const h = await household();
    const edesur = (await h.bill(h.ana)).json().obligation;
    await h.bill(h.luis);
    await h.pay(h.ana, edesur.id);
    const res = await request('POST', `/v1/spaces/${h.casa}/member-shares/${h.luisId}/settle`, { toAccountId: h.ids.household_bank }, h.luis, freshKey());
    expect(res.statusCode).toBe(201);
    expect(res.json().member).toMatchObject({ owedMinor: '0', settlements: [expect.objectContaining({ amountMinor: '150000' })] });
    expect(await h.balance(h.ana, h.ids.household_bank!)).toBe('4850000');
    expect((await h.list(h.ana)).filter((a) => a.type === 'income').every((a) => a.balanceMinor === '0')).toBe(true);
    const again = await request('POST', `/v1/spaces/${h.casa}/member-shares/${h.luisId}/settle`, { toAccountId: h.ids.household_bank }, h.luis, freshKey());
    expect(again.json().error.code).toBe('nothing_owed');
  });

  it('only the same bill joins: another amount, dates too far apart, or the same member again make a second one', async () => {
    const h = await household();
    const edesur = (await h.bill(h.ana)).json().obligation;
    expect((await h.bill(h.luis, { amountMinor: '310000' })).json().obligation.id).not.toBe(edesur.id);
    expect((await h.bill(h.luis, { startsOn: '2026-11-25', dayOfMonth: 25 })).json().obligation.id).not.toBe(edesur.id);
    expect((await h.bill(h.ana)).json().obligation.id).not.toBe(edesur.id);
    // The household can widen or close the window.
    expect((await request('PUT', `/v1/spaces/${h.casa}/shared-bills/settings`, { windowDays: 0 }, h.luis)).statusCode).toBe(403);
    expect((await request('PUT', `/v1/spaces/${h.casa}/shared-bills/settings`, { windowDays: 0 }, h.ana)).json()).toEqual({ windowDays: 0 });
    const other = (await h.bill(h.ana, { payee: 'CAASD', amountMinor: '80000' })).json().obligation;
    expect((await h.bill(h.luis, { payee: 'CAASD', amountMinor: '80000' })).json().obligation.id).not.toBe(other.id);
  });

  it('shares add up to the whole, among members of the household', async () => {
    const h = await household();
    const edesur = (await h.bill(h.ana)).json().obligation;
    expect((await h.shares(h.ana, edesur.id, [{ memberUserId: h.anaId, shareBps: 6000 }, { memberUserId: h.luisId, shareBps: 3000 }])).json().error.code).toBe('shares_not_whole');
    await signedIn('pedro@example.com');
    const pedro = (await t.db.select().from(users).where(eq(users.email, 'pedro@example.com')))[0]!.id;
    expect((await h.shares(h.ana, edesur.id, [{ memberUserId: h.anaId, shareBps: 5000 }, { memberUserId: pedro, shareBps: 5000 }])).json().error.code).toBe('not_a_member');
    expect((await h.shares(h.ana, edesur.id, [{ memberUserId: h.anaId, shareBps: 5000 }, { memberUserId: h.anaId, shareBps: 5000 }])).json().error.code).toBe('duplicate_member');
  });

  it('a bill belonging to one member charges nobody; outside a household nothing is shared', async () => {
    const h = await household();
    const solo = (await h.bill(h.ana, { payee: 'Netflix', amountMinor: '59900', kind: 'subscription' })).json().obligation;
    await h.pay(h.ana, solo.id);
    expect(await h.balanceByName(h.ana, 'ana@example.com debe al hogar')).toBeUndefined();
    const personal: string = (await request('GET', '/v1/auth/session', undefined, h.ana)).json().activeSpaceId;
    const mine = await request('POST', `/v1/spaces/${personal}/obligations`, { kind: 'recurring_bill', payee: 'Edesur', amountMinor: '300000', cadence: 'monthly', dayOfMonth: 15, startsOn: '2026-11-15' }, h.ana, freshKey());
    expect(mine.json().obligation.shares).toEqual([]);
  });
});
