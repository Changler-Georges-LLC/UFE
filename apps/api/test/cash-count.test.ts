import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { cashCounts, journalEntries, memberships, Role, users } from '../src/db/schema';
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
const freshKey = () => `cash-count-test-${++keys}-0000`;

function request(method: 'GET' | 'POST', url: string, payload?: unknown, cookie?: string, key?: string) {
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

type Acc = { id: string; templateKey: string | null; balanceMinor: string; type: string; isGroup: boolean };

async function setup(email = 'maria@example.com') {
  const cookie = await signedIn(email);
  const space: string = (await request('GET', '/v1/auth/session', undefined, cookie)).json().activeSpaceId;
  const byKey = async (spaceId = space): Promise<Record<string, Acc>> =>
    Object.fromEntries(
      ((await request('GET', `/v1/spaces/${spaceId}/accounts`, undefined, cookie)).json().accounts as Acc[]).map((a) => [
        a.templateKey ?? a.id,
        a,
      ]),
    );
  const ids = Object.fromEntries(Object.entries(await byKey()).map(([k, a]) => [k, a.id]));
  const count = (body: Record<string, unknown>, key = freshKey(), who = cookie, spaceId = space) =>
    request('POST', `/v1/spaces/${spaceId}/cash-counts`, { accountId: ids.cash, date: '2026-11-02', ...body }, who, key);
  const withdraw = async (amountMinor: string) => {
    // Cash comes out of the bank: a transfer into the cash account.
    const res = await request(
      'POST',
      `/v1/spaces/${space}/transfers`,
      { fromAccountId: ids.bank, toAccountId: ids.cash, amountMinor, date: '2026-11-01' },
      cookie,
      freshKey(),
    );
    if (res.statusCode !== 201) throw new Error(res.body);
  };
  return { cookie, space, ids, byKey, count, withdraw };
}

describe('US-015 count your cash and record the difference (FR-030)', () => {
  it('AC-03.4: short by RD$250 with a reason, a variance entry exists and cash equals what was counted', async () => {
    const s = await setup();
    await s.withdraw('670000');

    const res = await s.count({ countedMinor: '645000', reason: 'change_error', note: 'Vuelto mal dado en el colmado' });

    expect(res.statusCode).toBe(201);
    expect(res.json().count).toMatchObject({
      expectedMinor: '670000',
      countedMinor: '645000',
      varianceMinor: '-25000',
      reason: 'change_error',
      note: 'Vuelto mal dado en el colmado',
      entryId: expect.any(String),
    });
    const chart = await s.byKey();
    expect(chart.cash!.balanceMinor).toBe('645000');
    // RCP-18: the shortfall is its own visible line, never absorbed.
    expect(chart.cash_over_short!.balanceMinor).toBe('25000');
    const entry = (await request('GET', `/v1/spaces/${s.space}/entries/${res.json().count.entryId}`, undefined, s.cookie)).json().entry;
    expect(entry).toMatchObject({
      description: 'Diferencia en conteo de efectivo',
      isTransfer: false,
      lines: [
        { accountId: s.ids.cash_over_short, direction: 'debit', amountMinor: '25000' },
        { accountId: s.ids.cash, direction: 'credit', amountMinor: '25000' },
      ],
    });
  });

  it('more cash than expected posts the other way (RCP-19)', async () => {
    const s = await setup();
    await s.withdraw('100000');
    const res = await s.count({ countedMinor: '102000', reason: 'unrecorded_income' });
    expect(res.json().count.varianceMinor).toBe('2000');
    const chart = await s.byKey();
    expect(chart.cash!.balanceMinor).toBe('102000');
    expect(chart.cash_over_short!.balanceMinor).toBe('-2000');
  });

  it('a count that matches writes no entry and keeps no reason', async () => {
    const s = await setup();
    await s.withdraw('100000');
    const res = await s.count({ countedMinor: '100000', reason: 'other' });
    expect(res.json().count).toMatchObject({ varianceMinor: '0', entryId: null, reason: null });
    expect(await t.db.select().from(journalEntries)).toHaveLength(1);
  });

  it('a difference without a reason is refused, saying what was expected', async () => {
    const s = await setup();
    await s.withdraw('100000');
    const res = await s.count({ countedMinor: '90000' });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatchObject({
      code: 'reason_required',
      details: { expectedMinor: '100000', varianceMinor: '-10000' },
    });
    expect(await t.db.select().from(cashCounts)).toHaveLength(0);
    expect(await t.db.select().from(journalEntries)).toHaveLength(1);
  });

  it('counting zero cash is allowed; a negative count is not', async () => {
    const s = await setup();
    await s.withdraw('5000');
    expect((await s.count({ countedMinor: '0', reason: 'loss_or_theft' })).json().count.varianceMinor).toBe('-5000');
    expect((await s.count({ countedMinor: '-1', reason: 'other' })).statusCode).toBe(400);
  });

  it('a recount starts from what the last count left', async () => {
    const s = await setup();
    await s.withdraw('100000');
    await s.count({ countedMinor: '95000', reason: 'unrecorded_spending' });
    const again = await s.count({ countedMinor: '95000' });
    expect(again.json().count).toMatchObject({ expectedMinor: '95000', varianceMinor: '0' });
  });

  it('keeps a history of counts, newest first', async () => {
    const s = await setup();
    await s.withdraw('100000');
    await s.count({ countedMinor: '99000', reason: 'change_error' });
    t.clock.advance(60_000);
    await s.count({ countedMinor: '99000' });
    const list = (await request('GET', `/v1/spaces/${s.space}/accounts/${s.ids.cash}/cash-counts`, undefined, s.cookie)).json()
      .counts;
    expect(list.map((c: { varianceMinor: string }) => c.varianceMinor)).toEqual(['0', '-1000']);
  });

  it('only a cash account can be counted', async () => {
    const s = await setup();
    const res = await s.count({ accountId: s.ids.bank, countedMinor: '100' });
    expect(res.json().error.code).toBe('account_not_cash');
  });

  it('works for a cash account you added, and for a business till', async () => {
    const s = await setup();
    const cartera = (
      await request('POST', `/v1/spaces/${s.space}/accounts`, { kind: 'cash', name: 'Cartera', openingBalanceMinor: '3000' }, s.cookie, freshKey())
    ).json().account.id;
    expect((await s.count({ accountId: cartera, countedMinor: '3000' })).statusCode).toBe(201);

    const colmado = (await request('POST', '/v1/spaces', { kind: 'business', name: 'Colmado' }, s.cookie)).json().space.id;
    const till = (await s.byKey(colmado)).cash_register!.id;
    const res = await s.count({ accountId: till, countedMinor: '0' }, freshKey(), s.cookie, colmado);
    expect(res.statusCode).toBe(201);
  });

  it('is idempotent; a reused key with another figure is refused', async () => {
    const s = await setup();
    await s.withdraw('100000');
    const body = { countedMinor: '97500', reason: 'change_error' };
    const first = await s.count(body, 'count-once-0001');
    const replay = await s.count(body, 'count-once-0001');
    expect(replay.json()).toEqual(first.json());
    expect((await s.count({ ...body, countedMinor: '1' }, 'count-once-0001')).statusCode).toBe(409);
    expect(await t.db.select().from(cashCounts)).toHaveLength(1);
    expect((await s.byKey()).cash!.balanceMinor).toBe('97500');
  });

  it('refuses an archived account, another space’s account, and outsiders', async () => {
    const s = await setup();
    const other = await setup('luis@example.com');
    expect((await s.count({ accountId: other.ids.cash, countedMinor: '0' })).statusCode).toBe(404);
    expect((await s.count({ countedMinor: '0' }, freshKey(), other.cookie)).statusCode).toBe(403);
    await request('POST', `/v1/spaces/${s.space}/accounts/${s.ids.cash}/archive`, undefined, s.cookie);
    expect((await s.count({ countedMinor: '0' })).json().error.code).toBe('account_not_postable');
  });

  it.each([
    ['contributor', 201],
    ['viewer', 403],
  ] as const)('a %s may count the till: %s', async (role, status) => {
    const s = await setup();
    const colmado = (await request('POST', '/v1/spaces', { kind: 'business', name: 'Colmado' }, s.cookie)).json().space.id;
    const till = (await s.byKey(colmado)).cash_register!.id;
    const luis = await signedIn('luis@example.com');
    const [user] = await t.db.select().from(users).where(eq(users.email, 'luis@example.com'));
    await t.db.insert(memberships).values({ spaceId: colmado, userId: user!.id, role: role as Role });
    expect((await s.count({ accountId: till, countedMinor: '0' }, freshKey(), luis, colmado)).statusCode).toBe(status);
  });

  it('every chart has a cash over/short account, and a count is history that cannot be edited', async () => {
    const s = await setup();
    await s.withdraw('100000');
    await s.count({ countedMinor: '90000', reason: 'other' });
    expect((await s.byKey()).cash_over_short!.type).toBe('expense');
    await expect(t.db.update(cashCounts).set({ note: 'cambiado' })).rejects.toThrow();
    await expect(t.db.delete(cashCounts)).rejects.toThrow();
  });
});
