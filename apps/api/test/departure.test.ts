import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { accountShares, type Role, users } from '../src/db/schema';
import { rescale } from '../src/household/departure';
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
const freshKey = () => `departure-test-${++keys}-0000`;

function request(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown, cookie?: string, key?: string) {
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

type Acc = { id: string; templateKey: string | null; name: string | null; balanceMinor: string };

async function household(extra: string[] = []) {
  const ana = await signedIn('ana@example.com');
  const luis = await signedIn('luis@example.com');
  const casa: string = (await request('POST', '/v1/spaces', { kind: 'household', name: 'Casa' }, ana)).json().space.id;
  await join(ana, casa, 'luis@example.com', 'contributor' as Role, luis);
  const others: Record<string, string> = {};
  for (const email of extra) {
    others[email] = await signedIn(email);
    await join(ana, casa, email, 'contributor' as Role, others[email]!);
  }
  const list = async (who: string): Promise<Acc[]> => (await request('GET', `/v1/spaces/${casa}/accounts`, undefined, who)).json().accounts;
  const ids = Object.fromEntries((await list(ana)).filter((a) => a.templateKey).map((a) => [a.templateKey, a.id])) as Record<string, string>;
  const idOf = async (email: string) => (await t.db.select().from(users).where(eq(users.email, email)))[0]!.id;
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
  const byName = async (who: string, name: string) => (await list(who)).find((a) => a.name === name)?.balanceMinor;
  return { ana, luis, casa, ids, others, list, bill, byName, idOf, luisId: await idOf('luis@example.com'), anaId: await idOf('ana@example.com') };
}

// The test clock reads 2026-11-14.
describe('US-040 a member leaves: access ends, history stays', () => {
  it('AC-07.7: removed, Luis is refused on his next request — and everything he contributed remains', async () => {
    const h = await household();
    await request('POST', `/v1/spaces/${h.casa}/contributions`, { toAccountId: h.ids.household_bank, amountMinor: '1000000' }, h.luis, freshKey());
    await request('POST', `/v1/spaces/${h.casa}/member-advances`, { categoryAccountId: h.ids.food, amountMinor: '500000', description: 'Súper' }, h.luis, freshKey());
    const edesur = (await h.bill(h.ana)).json().obligation;
    await h.bill(h.luis);
    await request('POST', `/v1/spaces/${h.casa}/obligations/${edesur.id}/instances/2026-11-15/pay`, { paymentAccountId: h.ids.household_bank, paidOn: '2026-11-14' }, h.ana, freshKey());
    const mine = (await request('POST', `/v1/spaces/${h.casa}/accounts`, { kind: 'savings', name: 'Ahorro de Ana' }, h.ana, freshKey())).json().account;
    await request('PUT', `/v1/spaces/${h.casa}/accounts/${mine.id}/sharing`, { visibility: 'selected', memberIds: [h.luisId] }, h.ana);
    const before = { equity: await h.byName(h.ana, 'Aportes de luis@example.com'), owed: await h.byName(h.ana, 'Debemos a luis@example.com'), receivable: await h.byName(h.ana, 'luis@example.com debe al hogar') };

    expect((await request('DELETE', `/v1/spaces/${h.casa}/members/${h.luisId}`, undefined, h.ana)).statusCode).toBe(204);
    // Access ends on his very next request.
    expect((await request('GET', `/v1/spaces/${h.casa}/accounts`, undefined, h.luis)).statusCode).toBe(403);
    // Nothing he did is rewritten.
    expect({ equity: await h.byName(h.ana, 'Aportes de luis@example.com'), owed: await h.byName(h.ana, 'Debemos a luis@example.com'), receivable: await h.byName(h.ana, 'luis@example.com debe al hogar') }).toEqual(before);
    expect(before).toEqual({ equity: '1150000', owed: '500000', receivable: '150000' });
    const contributions = (await request('GET', `/v1/spaces/${h.casa}/contributions`, undefined, h.ana)).json();
    expect(contributions.members.find((m: { userId: string }) => m.userId === h.luisId)).toMatchObject({ former: true, allTimeMinor: '1000000' });
    const owed = (await request('GET', `/v1/spaces/${h.casa}/member-advances`, undefined, h.ana)).json().members;
    expect(owed.find((m: { userId: string }) => m.userId === h.luisId)).toMatchObject({ former: true, owedMinor: '500000' });
    // The household can still pay him back, and he can still be paid in full for what he owes.
    expect((await request('POST', `/v1/spaces/${h.casa}/member-advances/${h.luisId}/reimburse`, { fromAccountId: h.ids.household_bank }, h.ana, freshKey())).json().member).toMatchObject({ owedMinor: '0', former: true });
    // The future changes: Edesur is Ana's alone now, and nothing is shared with him by name.
    const ob = (await request('GET', `/v1/spaces/${h.casa}/obligations`, undefined, h.ana)).json().obligations.find((o: { id: string }) => o.id === edesur.id);
    expect(ob.shares.map((s: { memberUserId: string; shareBps: number }) => [s.memberUserId, s.shareBps])).toEqual([[h.anaId, 10000]]);
    expect(await t.db.select().from(accountShares).where(eq(accountShares.userId, h.luisId))).toEqual([]);
  });

  it('a member can leave on their own; the owner cannot, and nobody leaves their personal space', async () => {
    const h = await household();
    expect((await request('POST', `/v1/spaces/${h.casa}/leave`, {}, h.luis)).statusCode).toBe(204);
    expect((await request('GET', `/v1/spaces/${h.casa}/accounts`, undefined, h.luis)).statusCode).toBe(403);
    expect((await request('POST', `/v1/spaces/${h.casa}/leave`, {}, h.luis)).statusCode).toBe(403);
    const owner = await request('POST', `/v1/spaces/${h.casa}/leave`, {}, h.ana);
    expect(owner.json().error.code).toBe('owner_cannot_leave');
    const personal: string = (await request('GET', '/v1/auth/session', undefined, h.luis)).json().activeSpaceId;
    expect((await request('POST', `/v1/spaces/${personal}/leave`, {}, h.luis)).json().error.code).toBe('cannot_leave_personal');
    // The membership is marked, never deleted: who left, and when.
    const [row] = await t.pg.query<{ status: string; removed_by_user_id: string }>(`select status, removed_by_user_id from memberships where space_id = '${h.casa}' and user_id = '${h.luisId}'`).then((r) => r.rows);
    expect(row).toEqual({ status: 'removed', removed_by_user_id: h.luisId });
  });

  it('the others\u2019 shares grow back to the whole, in proportion', async () => {
    const h = await household(['marta@example.com']);
    const martaId = await h.idOf('marta@example.com');
    const edesur = (await h.bill(h.ana)).json().obligation;
    await h.bill(h.luis);
    await h.bill(h.others['marta@example.com']!);
    await request('PUT', `/v1/spaces/${h.casa}/obligations/${edesur.id}/shares`, { shares: [{ memberUserId: h.anaId, shareBps: 5000 }, { memberUserId: h.luisId, shareBps: 3000 }, { memberUserId: martaId, shareBps: 2000 }] }, h.ana);
    await request('POST', `/v1/spaces/${h.casa}/leave`, {}, h.others['marta@example.com']);
    const ob = (await request('GET', `/v1/spaces/${h.casa}/obligations`, undefined, h.ana)).json().obligations.find((o: { id: string }) => o.id === edesur.id);
    expect(ob.shares.map((s: { memberUserId: string; shareBps: number }) => [s.memberUserId, s.shareBps])).toEqual([
      [h.anaId, 6250],
      [h.luisId, 3750],
    ]);
  });

  it('the database will not forget the shares of someone who is still a member', async () => {
    const h = await household();
    const code = await t.pg.query(`select ufe_forget_departed_shares('${h.casa}', '${h.luisId}')`).then(
      () => null,
      (e: { code?: string }) => e.code,
    );
    expect(code).toBe('UF012');
  });

  it('rescales shares exactly', () => {
    expect(rescale([5000, 3000])).toEqual([6250, 3750]);
    expect(rescale([3333, 3333])).toEqual([5000, 5000]);
    expect(rescale([1, 1, 1])).toEqual([3334, 3333, 3333]);
    expect(rescale([7000])).toEqual([10000]);
  });
});
