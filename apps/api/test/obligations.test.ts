import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { journalEntries, obligationInstances } from '../src/db/schema';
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
const freshKey = () => `obligation-test-${++keys}-0000`;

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

type Instance = { obligationId: string; scheduledOn: string; dueOn: string; amountMinor: string; state: string; provenance: string | null; spendId: string | null; skipReason: string | null; amended: boolean };

async function setup(email = 'paula@example.com') {
  const cookie = await signedIn(email);
  const space: string = (await request('GET', '/v1/auth/session', undefined, cookie)).json().activeSpaceId;
  const read = async () =>
    (await request('GET', `/v1/spaces/${space}/accounts`, undefined, cookie)).json().accounts as { id: string; templateKey: string; balanceMinor: string }[];
  const ids = Object.fromEntries((await read()).map((a) => [a.templateKey, a.id]));
  const balances = async () => Object.fromEntries((await read()).map((a) => [a.templateKey, a.balanceMinor]));
  const url = (path: string) => `/v1/spaces/${space}/obligations${path}`;
  const create = async (body: Record<string, unknown>) => {
    const res = await request(
      'POST',
      url(''),
      { kind: 'recurring_bill', payee: 'Edesur', amountMinor: '250000', cadence: 'monthly', dayOfMonth: 15, startsOn: '2026-11-01', categoryAccountId: ids.utilities, ...body },
      cookie,
      freshKey(),
    );
    if (res.statusCode !== 201) throw new Error(res.body);
    return res.json().obligation;
  };
  const outlook = async (days = 30) => (await request('GET', url(`?days=${days}`), undefined, cookie)).json();
  const act = (id: string, date: string, action: string, body: unknown, key?: string) =>
    request('POST', url(`/${id}/instances/${date}/${action}`), body, cookie, key);
  const available = async (horizon = 'month') => (await request('GET', `/v1/spaces/${space}/available-money?horizon=${horizon}`, undefined, cookie)).json();
  const commitments = async (horizon = 'month') =>
    (await available(horizon)).components.find((c: { key: string }) => c.key === 'commitments');
  const fund = async (amountMinor: string) =>
    request(
      'POST',
      `/v1/spaces/${space}/entries`,
      {
        date: '2026-11-01',
        description: 'Saldo inicial',
        lines: [
          { accountId: ids.bank, direction: 'debit', amountMinor },
          { accountId: ids.opening_balance, direction: 'credit', amountMinor },
        ],
      },
      cookie,
      freshKey(),
    );
  return { cookie, space, ids, balances, url, create, outlook, act, available, commitments, fund };
}

describe('schedules for bills', () => {
  it('a one-off falls once; a yearly one keeps its day, 29 February on the 28th in other years', () => {
    expect(instanceDates({ cadence: 'once', dayOfMonth: null, startsOn: '2026-12-05', endsOn: null }, '2026-11-01', '2027-12-31')).toEqual(['2026-12-05']);
    expect(instanceDates({ cadence: 'once', dayOfMonth: null, startsOn: '2026-12-05', endsOn: null }, '2026-12-06', '2027-12-31')).toEqual([]);
    expect(instanceDates({ cadence: 'yearly', dayOfMonth: null, startsOn: '2028-02-29', endsOn: null }, '2028-01-01', '2030-12-31')).toEqual([
      '2028-02-29',
      '2029-02-28',
      '2030-02-28',
    ]);
  });
});

// The test clock reads 2026-11-14.
describe('US-023 bills and subscriptions with their due dates', () => {
  it('AC-05.1: a recurring bill due on the 15th has exactly one instance that month, in committed outflows', async () => {
    const s = await setup();
    const bill = await s.create({});
    expect(bill).toMatchObject({ kind: 'recurring_bill', payee: 'Edesur', cadence: 'monthly', dayOfMonth: 15 });
    expect(bill.next).toMatchObject({ scheduledOn: '2026-11-15', dueOn: '2026-11-15', state: 'upcoming', amountMinor: '250000' });
    const soon = (await s.outlook()).dueSoon.filter((i: Instance) => i.obligationId === bill.id && i.dueOn.startsWith('2026-11'));
    expect(soon).toHaveLength(1);
    const c = await s.commitments();
    expect(c).toMatchObject({ amountMinor: '250000', connected: true });
    expect(c.obligations.map((i: Instance) => i.dueOn)).toEqual(['2026-11-15']);
  });

  it('AC-05.6: exactly the obligations due within the horizon reduce available money', async () => {
    const s = await setup();
    await s.fund('10000000');
    await s.create({ payee: 'Claro', dayOfMonth: 20, amountMinor: '180000' });
    await s.create({ kind: 'one_off', cadence: undefined, dayOfMonth: undefined, payee: 'Mecánico', startsOn: '2026-12-05', amountMinor: '900000' });
    await s.create({ kind: 'subscription', payee: 'Netflix', cadence: 'monthly', dayOfMonth: 14, amountMinor: '59900', categoryAccountId: s.ids.other_expense });
    // Today: only Netflix (due today). This month: Netflix and Claro. A year ahead: everything up to then.
    expect((await s.available('now')).totalMinor).toBe('9940100');
    expect((await s.available('month')).totalMinor).toBe('9760100');
    const all = await s.commitments('all');
    expect(all.obligations.filter((i: Instance) => i.dueOn === '2026-12-05')).toHaveLength(1);
    expect((await s.available('month')).confidence).toEqual({ level: 'complete', reasons: [] });
  });

  it('paying through UFE records the purchase and settles the instance in one go', async () => {
    const s = await setup();
    const bill = await s.create({});
    const res = await s.act(bill.id, '2026-11-15', 'pay', { paymentAccountId: s.ids.bank, paidOn: '2026-11-14' }, freshKey());
    expect(res.statusCode).toBe(200);
    const paid = res.json().instance;
    expect(paid).toMatchObject({ state: 'paid', provenance: 'ledger', paidOn: '2026-11-14' });
    const b = await s.balances();
    expect(b.utilities).toBe('250000');
    expect(b.bank).toBe('-250000');
    const spend = (await request('GET', `/v1/spaces/${s.space}/spending/${paid.spendId}`, undefined, s.cookie)).json().spend;
    expect(spend).toMatchObject({ payee: 'Edesur', totalMinor: '250000', spentOn: '2026-11-14' });
    expect((await s.commitments()).amountMinor).toBe('0');
    expect((await s.outlook()).settled.map((i: Instance) => i.state)).toEqual(['paid']);
  });

  it('a retry with the same key replays; a second payment is refused; nothing posts twice', async () => {
    const s = await setup();
    const bill = await s.create({});
    const key = freshKey();
    const first = (await s.act(bill.id, '2026-11-15', 'pay', { paymentAccountId: s.ids.bank }, key)).json().instance;
    const again = await s.act(bill.id, '2026-11-15', 'pay', { paymentAccountId: s.ids.bank }, key);
    expect(again.statusCode).toBe(200);
    expect(again.json().instance).toEqual(first);
    const second = await s.act(bill.id, '2026-11-15', 'pay', { paymentAccountId: s.ids.bank }, freshKey());
    expect(second.statusCode).toBe(409);
    expect(second.json().error.code).toBe('already_settled');
    expect(await t.db.select().from(journalEntries)).toHaveLength(1);
  });

  it('AC-05.4: marked paid outside UFE, it reads user-reported and no payment entry exists', async () => {
    const s = await setup();
    const bill = await s.create({});
    const res = await s.act(bill.id, '2026-11-15', 'mark-paid', { paidOn: '2026-11-13', note: 'Pagado en el banco' });
    expect(res.json().instance).toMatchObject({ state: 'paid', provenance: 'user_reported', spendId: null, paidOn: '2026-11-13', note: 'Pagado en el banco' });
    expect(await t.db.select().from(journalEntries)).toHaveLength(0);
    expect((await s.commitments()).amountMinor).toBe('0');
  });

  it('AC-05.5: a skipped instance keeps its reason and is never treated as paid', async () => {
    const s = await setup();
    const gym = await s.create({ kind: 'subscription', payee: 'Body Shop', dayOfMonth: 20, amountMinor: '300000', categoryAccountId: s.ids.health });
    const res = await s.act(gym.id, '2026-11-20', 'skip', { reason: 'Congelé la membresía este mes' });
    expect(res.json().instance).toMatchObject({ state: 'skipped', skipReason: 'Congelé la membresía este mes', provenance: null, spendId: null });
    expect((await s.act(gym.id, '2026-11-20', 'pay', { paymentAccountId: s.ids.bank }, freshKey())).json().error.code).toBe('already_settled');
    expect((await s.act(gym.id, '2026-12-20', 'skip', { reason: '' })).statusCode).toBe(400);
    expect((await s.commitments()).amountMinor).toBe('0');
    const budget = (await request('GET', `/v1/spaces/${s.space}/budgets?month=2026-11`, undefined, s.cookie)).json();
    expect(budget.totals.committedMinor).toBe('0');
  });

  it('dates that passed with nothing recorded lapse; they are still owed', async () => {
    const s = await setup();
    const water = await s.create({ payee: 'CAASD', dayOfMonth: 10, startsOn: '2026-09-01', amountMinor: '80000' });
    const o = await s.outlook();
    expect(o.lapsed.map((i: Instance) => i.dueOn)).toEqual(['2026-09-10', '2026-10-10', '2026-11-10']);
    expect(o.totals.lapsedMinor).toBe('240000');
    expect((await s.commitments('now')).amountMinor).toBe('240000');
    await s.act(water.id, '2026-09-10', 'mark-paid', {});
    expect((await s.outlook()).lapsed).toHaveLength(2);
  });

  it('an instance can be amended — more this month, or another day — and only while it is owed', async () => {
    const s = await setup();
    const bill = await s.create({});
    const res = await request('PATCH', s.url(`/${bill.id}/instances/2026-11-15`), { amountMinor: '310000', dueOn: '2026-11-18' }, s.cookie);
    expect(res.json().instance).toMatchObject({ scheduledOn: '2026-11-15', dueOn: '2026-11-18', amountMinor: '310000', amended: true, state: 'upcoming' });
    expect((await s.commitments()).amountMinor).toBe('310000');
    const paid = (await s.act(bill.id, '2026-11-15', 'pay', { paymentAccountId: s.ids.bank }, freshKey())).json().instance;
    expect(paid).toMatchObject({ state: 'paid', amountMinor: '310000' });
    expect((await s.balances()).utilities).toBe('310000');
    const late = await request('PATCH', s.url(`/${bill.id}/instances/2026-11-15`), { amountMinor: '1' }, s.cookie);
    expect(late.json().error.code).toBe('already_settled');
    expect((await request('PATCH', s.url(`/${bill.id}/instances/2026-12-15`), {}, s.cookie)).statusCode).toBe(400);
  });

  it('a subscription can be cancelled: nothing after, the past kept; a yearly one shows its next date', async () => {
    const s = await setup();
    const sub = await s.create({ kind: 'subscription', payee: 'Spotify', dayOfMonth: 25, amountMinor: '45000' });
    const stopped = (await request('POST', s.url(`/${sub.id}/stop`), {}, s.cookie)).json().obligation;
    expect(stopped).toMatchObject({ endsOn: '2026-11-14', next: null });
    expect((await s.commitments('all')).amountMinor).toBe('0');
    const domain = await s.create({ kind: 'subscription', payee: 'Dominio ufe.do', cadence: 'yearly', dayOfMonth: undefined, startsOn: '2026-03-02', amountMinor: '120000' });
    expect(domain.next).toMatchObject({ dueOn: '2027-03-02' });
  });

  it('only dates the schedule produces exist', async () => {
    const s = await setup();
    const bill = await s.create({});
    const res = await s.act(bill.id, '2026-11-16', 'skip', { reason: 'x' });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('instance_not_found');
  });
});

describe('what is refused', () => {
  it('a cadence on a one-off, a monthly bill without its day, an income category, kinds that come later', async () => {
    const s = await setup();
    const post = (body: Record<string, unknown>) =>
      request('POST', s.url(''), { kind: 'recurring_bill', payee: 'X', amountMinor: '100', startsOn: '2026-11-20', ...body }, s.cookie, freshKey());
    expect((await post({ kind: 'one_off', cadence: 'monthly', dayOfMonth: 1 })).json().error.code).toBe('cadence_not_allowed');
    expect((await post({ cadence: 'monthly' })).json().error.code).toBe('day_of_month_mismatch');
    expect((await post({ cadence: 'biweekly', dayOfMonth: 3 })).json().error.code).toBe('day_of_month_mismatch');
    expect((await post({ cadence: 'biweekly', categoryAccountId: s.ids.salary })).json().error.code).toBe('account_not_expense');
    expect((await post({ kind: 'informal', cadence: 'biweekly' })).statusCode).toBe(400);
    expect((await post({ cadence: 'biweekly', payee: ' ' })).statusCode).toBe(400);
    const ok = await post({ cadence: 'biweekly' });
    expect(ok.json().obligation.categoryAccountId).toBe(s.ids.other_expense);
  });

  it('paying from something that is not money; outsiders; a settled instance in the database', async () => {
    const s = await setup();
    const bill = await s.create({});
    expect((await s.act(bill.id, '2026-11-15', 'pay', { paymentAccountId: s.ids.food }, freshKey())).json().error.code).toBe('account_not_money');
    const outsider = await signedIn('pedro@example.com');
    expect((await request('GET', s.url(''), undefined, outsider)).statusCode).toBe(403);
    expect((await request('POST', s.url(`/${bill.id}/instances/2026-11-15/skip`), { reason: 'x' }, outsider)).statusCode).toBe(403);
    await s.act(bill.id, '2026-11-15', 'skip', { reason: 'Error de la factura' });
    const code = await t.db
      .update(obligationInstances)
      .set({ skipReason: 'otro' })
      .then(
        () => null,
        (e: { code?: string; cause?: { code?: string } }) => e.cause?.code ?? e.code,
      );
    expect(code).toBe('UF002');
  });
});

describe('FR-047 budgets see what obligations commit', () => {
  it('committed and discretionary come from the month’s obligations', async () => {
    const s = await setup();
    await request('PUT', `/v1/spaces/${s.space}/budgets/2026-11/${s.ids.utilities}`, { amountMinor: '400000' }, s.cookie);
    await s.create({});
    await s.create({ kind: 'subscription', payee: 'Netflix', dayOfMonth: 28, amountMinor: '59900', categoryAccountId: s.ids.other_expense });
    const month = (await request('GET', `/v1/spaces/${s.space}/budgets?month=2026-11`, undefined, s.cookie)).json();
    expect(month.totals).toMatchObject({ budgetMinor: '400000', committedMinor: '309900', discretionaryMinor: '90100' });
    expect(month.lines[0]).toMatchObject({ categoryAccountId: s.ids.utilities, committedMinor: '250000' });
  });
});

describe('cancelling a bill that has not started', () => {
  it('ends it the day before it starts, so it never falls due — unless something on it was settled', async () => {
    const p = await setup();
    // The test clock reads 2026-11-14; this one starts on the 21st.
    const later = await p.create({ payee: 'Gimnasio', dayOfMonth: 21, startsOn: '2026-11-21' });
    const res = await request('POST', p.url(`/${later.id}/stop`), {}, p.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json().obligation).toMatchObject({ endsOn: '2026-11-20', next: null });
    expect((await p.outlook(60)).dueSoon.some((i: Instance) => i.obligationId === later.id)).toBe(false);

    // One already paid early cannot be cancelled out of existence.
    const paid = await p.create({ payee: 'Seguro', dayOfMonth: 25, startsOn: '2026-11-25' });
    expect((await p.act(paid.id, '2026-11-25', 'mark-paid', { paidOn: '2026-11-14' }, freshKey())).statusCode).toBe(200);
    expect((await request('POST', p.url(`/${paid.id}/stop`), {}, p.cookie)).json().error.code).toBe('ends_before_start');
  });
});

// ---- Quick win: Dominican holidays (Ley 139-97) --------------------------------------------------

describe('holidays: a due date on a day nobody works says so', () => {
  it('publishes each year as the Ministerio de Trabajo did, moved days and their source included', async () => {
    const y26 = (await request('GET', '/v1/holidays?year=2026')).json();
    expect(y26.published).toBe(true);
    expect(y26.holidays).toHaveLength(12);
    // Tuesday → the Monday before; Friday → the Monday after; a Sunday stays where it falls.
    expect(y26.holidays.find((h: { key: string }) => h.key === 'epiphany')).toMatchObject({ observedOn: '2026-01-05', originalOn: '2026-01-06', moved: true });
    expect(y26.holidays.find((h: { key: string }) => h.key === 'labour_day')).toMatchObject({ observedOn: '2026-05-04', originalOn: '2026-05-01', moved: true });
    expect(y26.holidays.find((h: { key: string }) => h.key === 'restoration')).toMatchObject({ observedOn: '2026-08-16', moved: false });
    expect(y26.holidays[0].source).toMatchObject({ confidence: 'secondary', retrievedOn: '2026-11-17' });
    const y27 = (await request('GET', '/v1/holidays?year=2027')).json();
    expect(y27.holidays.map((h: { observedOn: string }) => h.observedOn)).toContain('2027-01-25');
    // A year nobody has published yet is said to be so, not guessed.
    expect((await request('GET', '/v1/holidays?year=2028')).json()).toMatchObject({ published: false, holidays: [] });
    expect((await request('GET', '/v1/holidays?year=nope')).statusCode).toBe(400);
  });

  it('marks a due date on a weekend or a holiday with the next working day; a working day is left alone', async () => {
    const p = await setup();
    // The test clock reads 2026-11-14 (a Saturday).
    await p.create({ payee: 'Alquiler', dayOfMonth: 25 }); // 25 Nov (Wed), then Christmas (Fri 25 Dec)
    await p.create({ payee: 'Internet', dayOfMonth: 21 }); // 21 Nov (Sat), 21 Dec (Mon)
    const o = await p.outlook(45);
    expect(o.nonWorkingDays['2026-12-25']).toEqual({ reason: 'holiday', holiday: 'christmas', nextWorkingDay: '2026-12-28' });
    expect(o.nonWorkingDays['2026-11-21']).toEqual({ reason: 'saturday', holiday: null, nextWorkingDay: '2026-11-23' });
    expect(o.nonWorkingDays['2026-11-25']).toBeUndefined();
    expect(o.nonWorkingDays['2026-12-21']).toBeUndefined();
  });
});
