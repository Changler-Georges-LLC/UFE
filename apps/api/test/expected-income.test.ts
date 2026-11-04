import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { expectedIncome, incomeRecords, journalEntries } from '../src/db/schema';
import { instanceDates } from '../src/income/schedule';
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
const freshKey = () => `expected-test-${++keys}-0000`;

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

type Item = { key: string; source: string; dueOn: string; state: string; amountMinor: string };

async function setup(email = 'ana@example.com') {
  const cookie = await signedIn(email);
  const space: string = (await request('GET', '/v1/auth/session', undefined, cookie)).json().activeSpaceId;
  const read = async () =>
    (await request('GET', `/v1/spaces/${space}/accounts`, undefined, cookie)).json().accounts as {
      id: string;
      templateKey: string;
      balanceMinor: string;
    }[];
  const ids = Object.fromEntries((await read()).map((a) => [a.templateKey, a.id]));
  const balances = async () => Object.fromEntries((await read()).map((a) => [a.templateKey, a.balanceMinor]));
  const url = (path: string) => `/v1/spaces/${space}/${path}`;
  const post = (path: string, body: unknown, key: string | undefined = freshKey()) => request('POST', url(path), body, cookie, key);
  const outlook = async (days = 60) => (await request('GET', url(`expected-income?days=${days}`), undefined, cookie)).json();
  const available = async (horizon = 'month') => (await request('GET', url(`available-money?horizon=${horizon}`), undefined, cookie)).json();
  const expectOne = async (body: Record<string, unknown>) => {
    const res = await post('expected-income', { source: 'Agencia Caribe', dueOn: '2026-11-25', amountMinor: '2000000', ...body });
    if (res.statusCode !== 201) throw new Error(res.body);
    return res.json().expected;
  };
  const rule = async (body: Record<string, unknown>) => {
    const res = await post('income-rules', { source: 'Agencia Caribe', amountMinor: '4500000', ...body });
    if (res.statusCode !== 201) throw new Error(res.body);
    return res.json().rule;
  };
  return { cookie, space, ids, balances, post, outlook, available, expectOne, rule };
}

describe('FR-041 the dates a rule produces', () => {
  const r = (cadence: 'monthly' | 'twice_monthly' | 'biweekly', extra: Partial<{ dayOfMonth: number; startsOn: string; endsOn: string }> = {}) => ({
    cadence,
    dayOfMonth: cadence === 'monthly' ? (extra.dayOfMonth ?? 10) : null,
    startsOn: extra.startsOn ?? '2026-01-01',
    endsOn: extra.endsOn ?? null,
  });

  it('monthly on the 31st falls on each month’s last day, leap years included', () => {
    expect(instanceDates(r('monthly', { dayOfMonth: 31 }), '2026-11-01', '2027-03-31')).toEqual([
      '2026-11-30',
      '2026-12-31',
      '2027-01-31',
      '2027-02-28',
      '2027-03-31',
    ]);
    expect(instanceDates(r('monthly', { dayOfMonth: 30 }), '2028-02-01', '2028-02-29')).toEqual(['2028-02-29']);
  });

  it('the quincena is the 15th and the last day', () => {
    expect(instanceDates(r('twice_monthly'), '2026-11-01', '2027-02-28')).toEqual([
      '2026-11-15',
      '2026-11-30',
      '2026-12-15',
      '2026-12-31',
      '2027-01-15',
      '2027-01-31',
      '2027-02-15',
      '2027-02-28',
    ]);
  });

  it('every two weeks counts from the start, whatever the window', () => {
    const rule = r('biweekly', { startsOn: '2026-10-02' });
    expect(instanceDates(rule, '2026-10-01', '2026-11-30')).toEqual(['2026-10-02', '2026-10-16', '2026-10-30', '2026-11-13', '2026-11-27']);
    expect(instanceDates(rule, '2026-11-14', '2026-12-31')).toEqual(['2026-11-27', '2026-12-11', '2026-12-25']);
  });

  it('nothing before the start or after the end', () => {
    expect(instanceDates(r('monthly', { startsOn: '2026-11-11', endsOn: '2027-01-09' }), '2026-01-01', '2027-12-31')).toEqual([
      '2026-12-10',
    ]);
    expect(instanceDates(r('monthly', { endsOn: '2026-05-01' }), '2026-11-01', '2026-12-31')).toEqual([]);
  });
});

// The test clock reads 2026-11-14.
describe('US-019 expected income never counts as money you can spend', () => {
  it('AC-04.2: RD$20,000 expected leaves available money untouched, and is named beside it', async () => {
    const s = await setup();
    await s.post('entries', {
      date: '2026-11-01',
      description: 'Saldo inicial',
      lines: [
        { accountId: s.ids.bank, direction: 'debit', amountMinor: '3000000' },
        { accountId: s.ids.opening_balance, direction: 'credit', amountMinor: '3000000' },
      ],
    });
    const before = await s.available();
    const item = await s.expectOne({ dueOn: '2026-11-25' });
    expect(item).toMatchObject({ source: 'Agencia Caribe', dueOn: '2026-11-25', state: 'expected', amountMinor: '2000000' });

    const after = await s.available();
    expect(after.totalMinor).toBe(before.totalMinor);
    expect(after.totalMinor).toBe('3000000');
    expect(after.excluded.find((e: { key: string }) => e.key === 'expected_income').amountMinor).toBe('2000000');
    // Not due today, so the "now" figure does not even mention it.
    const now = await s.available('now');
    expect(now.excluded.find((e: { key: string }) => e.key === 'expected_income').amountMinor).toBe('0');
    expect(await t.db.select().from(journalEntries).where(eq(journalEntries.spaceId, s.space))).toHaveLength(1);
  });

  it('a monthly rule’s instances count as expected for the month, each settled one drops out', async () => {
    const s = await setup();
    const rule = await s.rule({ cadence: 'twice_monthly', startsOn: '2026-11-01', amountMinor: '1000000' });
    expect(rule.nextDueOn).toBe('2026-11-15');
    // The 15th and the 30th are both still to come this month.
    expect((await s.available()).excluded.find((e: { key: string }) => e.key === 'expected_income').amountMinor).toBe('2000000');
    await s.post(`income-rules/${rule.id}/instances/2026-11-15/receive`, { depositAccountId: s.ids.bank });
    const after = await s.available();
    expect(after.excluded.find((e: { key: string }) => e.key === 'expected_income').amountMinor).toBe('1000000');
    expect(after.totalMinor).toBe('1000000');
  });

  it('shows what is coming, with totals', async () => {
    const s = await setup();
    await s.expectOne({ source: 'Cliente B', dueOn: '2026-12-01', amountMinor: '500000' });
    await s.expectOne({ source: 'Cliente A', dueOn: '2026-11-20', amountMinor: '1500000' });
    await s.expectOne({ source: 'Cliente C', dueOn: '2027-03-01', amountMinor: '900000' });
    const o = await s.outlook();
    expect(o.asOf).toBe('2026-11-14');
    expect(o.through).toBe('2027-01-13');
    expect(o.upcoming.map((i: Item) => i.source)).toEqual(['Cliente A', 'Cliente B']);
    expect(o.totals).toEqual({ upcomingMinor: '2000000', missedMinor: '0' });
  });
});

describe('when it arrives, or does not', () => {
  it('marking it received posts the income and settles it in one go', async () => {
    const s = await setup();
    const item = await s.expectOne({});
    const res = await s.post(`expected-income/${item.expectedId}/receive`, { depositAccountId: s.ids.bank, receivedOn: '2026-11-14' });
    expect(res.statusCode).toBe(200);
    const settled = res.json().expected;
    expect(settled).toMatchObject({ key: item.key, state: 'received', receivedMinor: null });
    expect(settled.incomeRecordId).toBeTruthy();
    const b = await s.balances();
    expect(b.bank).toBe('2000000');
    expect(b.freelance_income).toBe('2000000');
    expect((await s.available()).totalMinor).toBe('2000000');
    const o = await s.outlook();
    expect(o.upcoming).toEqual([]);
    expect(o.settled.map((i: Item) => i.state)).toEqual(['received']);
  });

  it('what arrived may differ from what was expected; both are kept', async () => {
    const s = await setup();
    const item = await s.expectOne({});
    const settled = (await s.post(`expected-income/${item.expectedId}/receive`, { depositAccountId: s.ids.bank, amountMinor: '1800000' })).json()
      .expected;
    expect(settled.amountMinor).toBe('2000000');
    expect(settled.receivedMinor).toBe('1800000');
    expect((await s.balances()).bank).toBe('1800000');
  });

  it('a retry with the same key replays; a second receive is refused; nothing posts twice', async () => {
    const s = await setup();
    const item = await s.expectOne({});
    const key = freshKey();
    const first = await s.post(`expected-income/${item.expectedId}/receive`, { depositAccountId: s.ids.bank }, key);
    const again = await s.post(`expected-income/${item.expectedId}/receive`, { depositAccountId: s.ids.bank }, key);
    expect(again.statusCode).toBe(200);
    expect(again.json().expected).toEqual(first.json().expected);
    const other = await s.post(`expected-income/${item.expectedId}/receive`, { depositAccountId: s.ids.bank });
    expect(other.statusCode).toBe(409);
    expect(other.json().error.code).toBe('already_settled');
    expect(await t.db.select().from(incomeRecords)).toHaveLength(1);
  });

  it('skipping keeps the reason and posts nothing', async () => {
    const s = await setup();
    const item = await s.expectOne({});
    const res = await s.post(`expected-income/${item.expectedId}/skip`, { reason: 'El cliente canceló el proyecto' }, undefined);
    expect(res.statusCode).toBe(200);
    expect(res.json().expected).toMatchObject({ state: 'skipped', skipReason: 'El cliente canceló el proyecto' });
    expect(await t.db.select().from(journalEntries)).toHaveLength(0);
    expect((await s.post(`expected-income/${item.expectedId}/skip`, { reason: 'otra vez' })).json().error.code).toBe('already_settled');
    expect((await s.post(`expected-income/${item.expectedId}/receive`, { depositAccountId: s.ids.bank })).json().error.code).toBe(
      'already_settled',
    );
  });

  it('a receive into a card is refused and leaves the expectation open', async () => {
    const s = await setup();
    const item = await s.expectOne({});
    const res = await s.post(`expected-income/${item.expectedId}/receive`, { depositAccountId: s.ids.credit_card });
    expect(res.json().error.code).toBe('account_not_money');
    expect((await s.outlook()).upcoming).toHaveLength(1);
  });
});

describe('AC-04.7 a missed instance is a gap, not zero income', () => {
  it('past dates with nothing recorded are findings; the future is expected', async () => {
    const s = await setup();
    const rule = await s.rule({ cadence: 'monthly', dayOfMonth: 10, startsOn: '2026-09-01' });
    const o = await s.outlook();
    expect(o.missed.map((i: Item) => [i.dueOn, i.state])).toEqual([
      ['2026-09-10', 'missed'],
      ['2026-10-10', 'missed'],
      ['2026-11-10', 'missed'],
    ]);
    expect(o.upcoming.map((i: Item) => i.dueOn)).toEqual(['2026-12-10', '2027-01-10']);
    expect(o.totals).toEqual({ upcomingMinor: '9000000', missedMinor: '13500000' });
    expect(o.rules).toEqual([expect.objectContaining({ id: rule.id, cadence: 'monthly', dayOfMonth: 10, nextDueOn: '2026-12-10' })]);
  });

  it('receiving or skipping an instance resolves its gap; the income shows in its month', async () => {
    const s = await setup();
    const rule = await s.rule({ cadence: 'monthly', dayOfMonth: 10, startsOn: '2026-09-01' });
    const got = await s.post(`income-rules/${rule.id}/instances/2026-10-10/receive`, {
      depositAccountId: s.ids.bank,
      receivedOn: '2026-10-12',
    });
    expect(got.json().expected).toMatchObject({ key: `rule:${rule.id}:2026-10-10`, state: 'received', ruleId: rule.id });
    await s.post(`income-rules/${rule.id}/instances/2026-09-10/skip`, { reason: 'Vacaciones sin paga' });
    const o = await s.outlook();
    expect(o.missed.map((i: Item) => i.dueOn)).toEqual(['2026-11-10']);
    expect(o.settled.map((i: Item) => [i.dueOn, i.state])).toEqual([
      ['2026-10-10', 'received'],
      ['2026-09-10', 'skipped'],
    ]);
    const months = (await request('GET', `/v1/spaces/${s.space}/income/months`, undefined, s.cookie)).json().months;
    expect(months.find((m: { month: string }) => m.month === '2026-10').recurringMinor).toBe('4500000');
  });

  it('only dates the rule produces can be settled, each once', async () => {
    const s = await setup();
    const rule = await s.rule({ cadence: 'monthly', dayOfMonth: 10, startsOn: '2026-09-01' });
    const wrong = await s.post(`income-rules/${rule.id}/instances/2026-10-11/receive`, { depositAccountId: s.ids.bank });
    expect(wrong.statusCode).toBe(404);
    expect(wrong.json().error.code).toBe('instance_not_found');
    const before = await s.post(`income-rules/${rule.id}/instances/2026-08-10/skip`, { reason: 'x' });
    expect(before.json().error.code).toBe('instance_not_found');
    const bad = await s.post(`income-rules/${rule.id}/instances/10-10-2026/skip`, { reason: 'x' });
    expect(bad.statusCode).toBe(400);
    await s.post(`income-rules/${rule.id}/instances/2026-10-10/receive`, { depositAccountId: s.ids.bank });
    const twice = await s.post(`income-rules/${rule.id}/instances/2026-10-10/receive`, { depositAccountId: s.ids.bank });
    expect(twice.statusCode).toBe(409);
    expect(await t.db.select().from(incomeRecords)).toHaveLength(1);
    expect(await t.db.select().from(journalEntries)).toHaveLength(1);
  });

  it('a one-off whose date passed is missed too', async () => {
    const s = await setup();
    await s.expectOne({ dueOn: '2026-11-01' });
    const o = await s.outlook();
    expect(o.missed.map((i: Item) => i.state)).toEqual(['missed']);
    expect(o.upcoming).toEqual([]);
  });

  it('stopping a rule ends its future instances and keeps its past', async () => {
    const s = await setup();
    const rule = await s.rule({ cadence: 'monthly', dayOfMonth: 10, startsOn: '2026-09-01' });
    const stopped = (await s.post(`income-rules/${rule.id}/stop`, {}, undefined)).json().rule;
    expect(stopped).toMatchObject({ endsOn: '2026-11-14', nextDueOn: null });
    const o = await s.outlook();
    expect(o.upcoming).toEqual([]);
    expect(o.missed).toHaveLength(3);
    expect((await s.post(`income-rules/${rule.id}/stop`, { endsOn: '2026-08-01' })).json().error.code).toBe('ends_before_start');
  });
});

describe('what is refused', () => {
  it('a monthly rule without its day, or a quincena with one', async () => {
    const s = await setup();
    for (const body of [
      { cadence: 'monthly', startsOn: '2026-11-01' },
      { cadence: 'twice_monthly', dayOfMonth: 15, startsOn: '2026-11-01' },
    ]) {
      const res = await s.post('income-rules', { source: 'X', amountMinor: '100', ...body });
      expect(res.json().error.code).toBe('day_of_month_mismatch');
    }
    for (const body of [{ cadence: 'yearly' }, { cadence: 'monthly', dayOfMonth: 32 }, { cadence: 'monthly', dayOfMonth: 0 }]) {
      const res = await s.post('income-rules', { source: 'X', amountMinor: '100', startsOn: '2026-11-01', ...body });
      expect(res.json().error.code, JSON.stringify(body)).toBe('validation_failed');
    }
  });

  it('an expense as the kind of income; the household space; outsiders', async () => {
    const s = await setup();
    const res = await s.post('expected-income', { source: 'X', dueOn: '2026-11-20', amountMinor: '100', categoryAccountId: s.ids.food });
    expect(res.json().error.code).toBe('account_not_income');
    const casa = (await request('POST', '/v1/spaces', { kind: 'household', name: 'Casa' }, s.cookie)).json().space.id;
    const home = await request(
      'POST',
      `/v1/spaces/${casa}/expected-income`,
      { source: 'X', dueOn: '2026-11-20', amountMinor: '100' },
      s.cookie,
      freshKey(),
    );
    expect(home.json().error.code).toBe('income_personal_only');
    const outsider = await signedIn('pedro@example.com');
    expect((await request('GET', `/v1/spaces/${s.space}/expected-income`, undefined, outsider)).statusCode).toBe(403);
    expect(
      (await request('POST', `/v1/spaces/${s.space}/expected-income`, { source: 'X', dueOn: '2026-11-20', amountMinor: '100' }, outsider, freshKey()))
        .statusCode,
    ).toBe(403);
  });

  it('the same key returns the same expectation or rule', async () => {
    const s = await setup();
    const key = freshKey();
    const body = { source: 'X', dueOn: '2026-11-20', amountMinor: '100' };
    const a = (await s.post('expected-income', body, key)).json().expected;
    const b = (await s.post('expected-income', body, key)).json().expected;
    expect(b).toEqual(a);
    const rk = freshKey();
    const r1 = (await s.post('income-rules', { source: 'X', amountMinor: '100', cadence: 'biweekly', startsOn: '2026-11-01' }, rk)).json();
    const r2 = (await s.post('income-rules', { source: 'X', amountMinor: '100', cadence: 'biweekly', startsOn: '2026-11-01' }, rk)).json();
    expect(r2).toEqual(r1);
  });

  it('the database keeps a settled expectation as it was', async () => {
    const s = await setup();
    const item = await s.expectOne({});
    await s.post(`expected-income/${item.expectedId}/skip`, { reason: 'canceló' });
    const code = (e: { code?: string; cause?: { code?: string } }) => e.cause?.code ?? e.code;
    const change = await t.db
      .update(expectedIncome)
      .set({ skipReason: 'otra' })
      .then(() => null, code);
    expect(change).toBe('UF002');
    const remove = await t.db
      .delete(expectedIncome)
      .then(() => null, code);
    expect(remove).toBe('UF002');
  });

  it('an open expectation can be settled but not rewritten', async () => {
    const s = await setup();
    const item = await s.expectOne({});
    const code = (e: { code?: string; cause?: { code?: string } }) => e.cause?.code ?? e.code;
    const rewrite = await t.db
      .update(expectedIncome)
      .set({ amountMinor: 1n })
      .where(eq(expectedIncome.id, item.expectedId))
      .then(() => null, code);
    expect(rewrite).toBe('UF002');
  });
});
