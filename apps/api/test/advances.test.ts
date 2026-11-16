import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { accessAudit, journalEntries, Role, users } from '../src/db/schema';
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
const freshKey = () => `advances-test-${++keys}-0000`;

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
  const list = async (who: string, space = casa): Promise<Acc[]> => (await request('GET', `/v1/spaces/${space}/accounts`, undefined, who)).json().accounts;
  const ids = Object.fromEntries((await list(ana)).filter((a) => a.templateKey).map((a) => [a.templateKey, a.id])) as Record<string, string>;
  const luisId = (await t.db.select().from(users).where(eq(users.email, 'luis@example.com')))[0]!.id;
  const anaId = (await t.db.select().from(users).where(eq(users.email, 'ana@example.com')))[0]!.id;
  const base = `/v1/spaces/${casa}/member-advances`;
  const advance = (who: string, body: Record<string, unknown>, key = freshKey()) =>
    request('POST', base, { categoryAccountId: ids.utilities, amountMinor: '500000', description: 'Luz de noviembre', paidOn: '2026-11-10', ...body }, who, key);
  const reimburse = (who: string, memberId: string, body: Record<string, unknown>, key = freshKey()) =>
    request('POST', `${base}/${memberId}/reimburse`, { fromAccountId: ids.household_bank, settledOn: '2026-11-12', ...body }, who, key);
  const members = async (who: string) => (await request('GET', base, undefined, who)).json().members;
  // The household's bank, shared with everyone and funded.
  await request('PUT', `/v1/spaces/${casa}/accounts/${ids.household_bank}/sharing`, { visibility: 'space' }, ana);
  await request(
    'POST',
    `/v1/spaces/${casa}/entries`,
    { date: '2026-11-01', description: 'Aporte inicial', lines: [{ accountId: ids.household_bank, direction: 'debit', amountMinor: '3000000' }, { accountId: ids.opening_balance, direction: 'credit', amountMinor: '3000000' }] },
    ana,
    freshKey(),
  );
  const balance = async (who: string, id: string) => (await list(who)).find((a) => a.id === id)!.balanceMinor;
  const incomeTotal = async (who: string, space = casa) => (await list(who, space)).filter((a) => a.type === 'income' && !a.isGroup).reduce((s, a) => s + BigInt(a.balanceMinor), 0n);
  return { ana, luis, casa, ids, luisId, anaId, advance, reimburse, members, list, balance, incomeTotal };
}

// The test clock reads 2026-11-14.
describe('US-035 a member pays a household bill and is owed it back', () => {
  it('AC-07.3: Luis pays the RD$5,000 electricity himself — the household owes him, and he has no expense', async () => {
    const h = await household();
    const res = await h.advance(h.luis, {});
    expect(res.statusCode).toBe(201);
    expect(res.json().member).toMatchObject({ userId: h.luisId, email: 'luis@example.com', owedMinor: '500000' });
    // The household's spending rose; a payable to Luis exists, in an account everyone sees.
    expect(await h.balance(h.ana, h.ids.utilities!)).toBe('500000');
    const payable = (await h.list(h.ana)).find((a) => a.name === 'Debemos a luis@example.com')!;
    expect(payable).toMatchObject({ type: 'liability', balanceMinor: '500000' });
    // No expense of Luis's anywhere: his own space has no entries at all.
    const personal: string = (await request('GET', '/v1/spaces', undefined, h.luis)).json().spaces.find((s: { kind: string }) => s.kind === 'personal').id;
    expect(await t.db.select().from(journalEntries).where(eq(journalEntries.spaceId, personal))).toHaveLength(0);
    // Every member sees what is owed and to whom.
    expect((await h.members(h.ana))[0]).toMatchObject({ email: 'luis@example.com', owedMinor: '500000', advances: [expect.objectContaining({ description: 'Luz de noviembre', amountMinor: '500000' })] });
  });

  it('AC-07.4: settling it — household cash falls, the payable clears, and no income appears anywhere', async () => {
    const h = await household();
    await h.advance(h.luis, {});
    const incomeBefore = await h.incomeTotal(h.ana);
    const res = await h.reimburse(h.ana, h.luisId, {});
    expect(res.statusCode).toBe(201);
    expect(res.json().member).toMatchObject({ owedMinor: '0', reimbursements: [expect.objectContaining({ amountMinor: '500000', settledOn: '2026-11-12' })] });
    expect(await h.balance(h.ana, h.ids.household_bank!)).toBe('2500000');
    expect((await h.list(h.ana)).find((a) => a.name === 'Debemos a luis@example.com')!.balanceMinor).toBe('0');
    expect(await h.incomeTotal(h.ana)).toBe(incomeBefore);
    expect(await h.incomeTotal(h.luis)).toBe(incomeBefore);
    const personal: string = (await request('GET', '/v1/spaces', undefined, h.luis)).json().spaces.find((s: { kind: string }) => s.kind === 'personal').id;
    expect(await h.incomeTotal(h.luis, personal)).toBe(0n);
  });

  it('pays back in parts, never more than is owed, and only what is owed', async () => {
    const h = await household();
    expect((await h.reimburse(h.ana, h.luisId, {})).json().error.code).toBe('nothing_owed');
    await h.advance(h.luis, {});
    await h.advance(h.luis, { amountMinor: '120000', categoryAccountId: h.ids.food, description: 'Compra del súper' });
    expect((await h.members(h.ana))[0].owedMinor).toBe('620000');
    const over = await h.reimburse(h.ana, h.luisId, { amountMinor: '700000' });
    expect(over.json().error).toMatchObject({ code: 'exceeds_owed', details: { owedMinor: '620000' } });
    expect((await h.reimburse(h.ana, h.luisId, { amountMinor: '200000' })).json().member.owedMinor).toBe('420000');
    expect((await h.reimburse(h.luis, h.luisId, {})).json().member.owedMinor).toBe('0');
    expect((await h.reimburse(h.ana, h.luisId, {})).json().error.code).toBe('nothing_owed');
  });

  it('pays back only from money the whole household shares', async () => {
    const h = await household();
    await h.advance(h.luis, {});
    expect((await h.reimburse(h.ana, h.luisId, { fromAccountId: h.ids.cash })).json().error.code).toBe('account_not_shared');
    // Luis's private wallet is not even visible to Ana: refused as unknown, and recorded.
    const wallet = (await request('POST', `/v1/spaces/${h.casa}/accounts`, { kind: 'cash', name: 'Cartera de Luis' }, h.luis, freshKey())).json().account;
    const res = await h.reimburse(h.ana, h.luisId, { fromAccountId: wallet.id });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('account_not_found');
    expect(await t.db.select().from(accessAudit)).toEqual([expect.objectContaining({ userId: h.anaId, targetId: wallet.id, action: 'reimburse' })]);
  });

  it('a bill goes to one of the household\u2019s spending categories; the date is today or before', async () => {
    const h = await household();
    expect((await h.advance(h.luis, { categoryAccountId: h.ids.household_bank })).json().error.code).toBe('not_expense_category');
    expect((await h.advance(h.luis, { paidOn: '2026-11-20' })).json().error.code).toBe('date_in_future');
    expect((await h.advance(h.luis, { amountMinor: '0' })).statusCode).toBe(400);
    expect((await h.advance(h.luis, { description: ' ' })).statusCode).toBe(400);
  });

  it('is recorded once per key, and only between members of a household', async () => {
    const h = await household();
    const key = freshKey();
    await h.advance(h.luis, {}, key);
    expect((await h.advance(h.luis, {}, key)).json().member.owedMinor).toBe('500000');
    expect((await h.advance(h.luis, { amountMinor: '1' }, key)).json().error.code).toBe('idempotency_key_reused');
    const colmado: string = (await request('POST', '/v1/spaces', { kind: 'business', name: 'Colmado' }, h.ana)).json().space.id;
    const res = await request('POST', `/v1/spaces/${colmado}/member-advances`, { categoryAccountId: h.ids.utilities, amountMinor: '1', description: 'x' }, h.ana, freshKey());
    expect(res.json().error.code).toBe('household_only');
    const outsider = await signedIn('pedro@example.com');
    expect((await request('GET', `/v1/spaces/${h.casa}/member-advances`, undefined, outsider)).statusCode).toBe(403);
  });
});
