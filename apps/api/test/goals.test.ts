import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { goalEvents, goals } from '../src/db/schema';
import { committedOutflows, monthlyEquivalent } from '../src/goals/commitments';
import { measure } from '../src/goals/goals.service';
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
const freshKey = () => `goal-test-${++keys}-0000`;

function request(method: 'GET' | 'POST' | 'PATCH', url: string, payload?: unknown, cookie?: string, key?: string) {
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

async function setup(email = 'yanet@example.com') {
  const cookie = await signedIn(email);
  const space: string = (await request('GET', '/v1/auth/session', undefined, cookie)).json().activeSpaceId;
  const accounts = (await request('GET', `/v1/spaces/${space}/accounts`, undefined, cookie)).json().accounts as { id: string; templateKey: string | null }[];
  const ids = Object.fromEntries(accounts.filter((a) => a.templateKey).map((a) => [a.templateKey, a.id]));
  const base = `/v1/spaces/${space}/goals`;
  const add = (body: Record<string, unknown> = {}, key = freshKey()) =>
    request('POST', base, { name: 'Fondo de emergencia', targetMinor: '12000000', targetDate: '2027-06-30', ...body }, cookie, key);
  const create = async (body: Record<string, unknown> = {}) => {
    const res = await add(body);
    if (res.statusCode !== 201) throw new Error(res.body);
    return res.json().goal;
  };
  const act = (id: string, action: string, reason?: string) =>
    request('POST', `${base}/${id}/${action}`, reason === undefined ? {} : { reason }, cookie);
  const edit = (id: string, body: Record<string, unknown>) => request('PATCH', `${base}/${id}`, body, cookie);
  const get = async (id: string) => (await request('GET', `${base}/${id}`, undefined, cookie)).json().goal;
  const list = async () => (await request('GET', base, undefined, cookie)).json().goals;
  const card = async () =>
    (await request('POST', `/v1/spaces/${space}/accounts`, { kind: 'credit_card', name: 'Visa BHD' }, cookie, freshKey())).json().account.id as string;
  const entry = async (lines: [string, 'debit' | 'credit', string][], date = '2026-11-02') => {
    const res = await request(
      'POST',
      `/v1/spaces/${space}/entries`,
      { date, description: 'Movimiento', lines: lines.map(([accountId, direction, amountMinor]) => ({ accountId, direction, amountMinor })) },
      cookie,
      freshKey(),
    );
    if (res.statusCode !== 201) throw new Error(res.body);
    return res.json().entry.id as string;
  };
  const fund = (to: string, amountMinor: string) => entry([[ids[to]!, 'debit', amountMinor], [ids.salary!, 'credit', amountMinor]], '2026-11-01');
  const transfer = async (from: string, to: string, amountMinor: string) => {
    const res = await request('POST', `/v1/spaces/${space}/transfers`, { date: '2026-11-03', fromAccountId: from, toAccountId: to, amountMinor }, cookie, freshKey());
    if (res.statusCode !== 201) throw new Error(res.body);
    return res.json();
  };
  const bill = async (body: Record<string, unknown>) => {
    const res = await request(
      'POST',
      `/v1/spaces/${space}/obligations`,
      { kind: 'recurring_bill', payee: 'Alquiler', amountMinor: '2500000', cadence: 'monthly', dayOfMonth: 5, startsOn: '2026-10-01', categoryAccountId: ids.utilities, ...body },
      cookie,
      freshKey(),
    );
    if (res.statusCode !== 201) throw new Error(res.body);
    return res.json().obligation;
  };
  const borrow = async (body: Record<string, unknown> = {}) => {
    const res = await request(
      'POST',
      `/v1/spaces/${space}/debts`,
      { lender: 'Banco Popular', principalMinor: '50000000', annualRateBps: 1800, startsOn: '2026-10-01', receivedIntoAccountId: ids.bank, ...body },
      cookie,
      freshKey(),
    );
    if (res.statusCode !== 201) throw new Error(res.body);
    return res.json().debt;
  };
  const commitments = async () => (await request('GET', `${base}/commitments`, undefined, cookie)).json().commitments;
  const emergency = (body: Record<string, unknown> = {}, key = freshKey()) =>
    request('POST', base, { name: 'Fondo de emergencia', kind: 'emergency_fund', months: 3, targetDate: '2027-11-30', ...body }, cookie, key);
  return { cookie, space, ids, add, create, act, edit, get, list, card, fund, entry, transfer, bill, borrow, commitments, emergency };
}

// The test clock reads 2026-11-14.
describe('US-028 a goal with a target, a date and a status', () => {
  it('records the target, the date and the account the money sits in, and starts active (FR-059)', async () => {
    const s = await setup();
    const goal = await s.create({ linkedAccountId: s.ids.bank, note: 'Tres meses de gastos' });
    expect(goal).toMatchObject({
      name: 'Fondo de emergencia',
      targetMinor: '12000000',
      targetDate: '2027-06-30',
      linkedAccountId: s.ids.bank,
      status: 'active',
      note: 'Tres meses de gastos',
      monthsLeft: 7,
      pastDate: false,
      history: [expect.objectContaining({ kind: 'created', reason: null })],
    });
    expect(await s.list()).toHaveLength(1);
  });

  it('a goal need not be tied to an account', async () => {
    const s = await setup();
    expect(await s.create()).toMatchObject({ linkedAccountId: null, status: 'active' });
  });

  it('is created once per idempotency key', async () => {
    const s = await setup();
    const key = freshKey();
    const first = await s.add({}, key);
    const again = await s.add({}, key);
    expect(again.json().goal.id).toBe(first.json().goal.id);
    expect(await t.db.select().from(goals)).toHaveLength(1);
    expect(await t.db.select().from(goalEvents)).toHaveLength(1);
  });

  it('refuses a non-positive target, a missing date or an empty name', async () => {
    const s = await setup();
    expect((await s.add({ targetMinor: '0' })).statusCode).toBe(400);
    expect((await s.add({ targetDate: undefined })).statusCode).toBe(400);
    expect((await s.add({ name: '  ' })).statusCode).toBe(400);
  });

  it('ties a goal only to a money account where money is kept, and to no other open goal', async () => {
    const s = await setup();
    expect((await s.add({ linkedAccountId: s.ids.food })).json().error.code).toBe('account_not_money');
    expect((await s.add({ linkedAccountId: await s.card() })).json().error.code).toBe('account_not_money');
    const first = await s.create({ linkedAccountId: s.ids.bank });
    const clash = await s.add({ name: 'Vacaciones', linkedAccountId: s.ids.bank });
    expect(clash.statusCode).toBe(409);
    expect(clash.json().error).toMatchObject({ code: 'account_already_linked', details: { goalId: first.id } });
    // Once that goal is abandoned the account is free again; reopening it then is refused.
    await s.act(first.id, 'abandon');
    const second = await s.create({ name: 'Vacaciones', linkedAccountId: s.ids.bank });
    expect(second.linkedAccountId).toBe(s.ids.bank);
    expect((await s.act(first.id, 'reopen')).json().error.code).toBe('account_already_linked');
  });

  it('a pause needs its reason, and the paused goal keeps its history (FR-063)', async () => {
    const s = await setup();
    const goal = await s.create();
    const silent = await s.act(goal.id, 'pause');
    expect(silent.statusCode).toBe(400);
    expect(silent.json().error.code).toBe('reason_required');
    const paused = (await s.act(goal.id, 'pause', 'Pagué la inscripción del colegio')).json().goal;
    expect(paused.status).toBe('paused');
    expect(paused.history.map((h: { kind: string }) => h.kind)).toEqual(['created', 'paused']);
    expect(paused.history[1].reason).toBe('Pagué la inscripción del colegio');
  });

  it('AC-06.6: a paused goal, resumed, still shows the pause and why; so does one abandoned and reopened', async () => {
    const s = await setup();
    const goal = await s.create({ linkedAccountId: s.ids.bank });
    await s.act(goal.id, 'pause', 'Gastos médicos este mes');
    await s.act(goal.id, 'resume');
    await s.act(goal.id, 'abandon', 'Cambié de plan');
    const reopened = (await s.act(goal.id, 'reopen')).json().goal;
    expect(reopened).toMatchObject({ status: 'active', targetMinor: '12000000', linkedAccountId: s.ids.bank });
    expect(reopened.history.map((h: { kind: string; reason: string | null }) => [h.kind, h.reason])).toEqual([
      ['created', null],
      ['paused', 'Gastos médicos este mes'],
      ['resumed', null],
      ['abandoned', 'Cambié de plan'],
      ['reopened', null],
    ]);
  });

  it('only allows the moves that make sense from where the goal stands', async () => {
    const s = await setup();
    const goal = await s.create();
    for (const action of ['resume', 'reopen']) {
      const res = await s.act(goal.id, action);
      expect(res.statusCode, action).toBe(409);
      expect(res.json().error.code).toBe('goal_transition_invalid');
    }
    expect((await s.act(goal.id, 'achieve')).json().goal.status).toBe('achieved');
    expect((await s.act(goal.id, 'pause', 'x')).statusCode).toBe(409);
    expect((await s.act(goal.id, 'abandon')).statusCode).toBe(409);
    expect((await s.act(goal.id, 'reopen')).json().goal.status).toBe('active');
    expect((await s.act(goal.id, 'explode')).statusCode).toBe(404);
  });

  it('an edit records what each field was and what it became; a closed goal must be reopened first', async () => {
    const s = await setup();
    const goal = await s.create();
    const edited = (await s.edit(goal.id, { targetMinor: '15000000', targetDate: '2027-12-31', linkedAccountId: s.ids.bank })).json().goal;
    expect(edited).toMatchObject({ targetMinor: '15000000', targetDate: '2027-12-31', linkedAccountId: s.ids.bank });
    expect(edited.history[1]).toMatchObject({
      kind: 'edited',
      changes: { targetMinor: ['12000000', '15000000'], targetDate: ['2027-06-30', '2027-12-31'], linkedAccountId: [null, s.ids.bank] },
    });
    // Unlinking, and a no-op edit leaves no event.
    expect((await s.edit(goal.id, { linkedAccountId: null })).json().goal.linkedAccountId).toBeNull();
    expect((await s.edit(goal.id, { name: 'Fondo de emergencia' })).json().goal.history).toHaveLength(3);
    await s.act(goal.id, 'achieve');
    expect((await s.edit(goal.id, { name: 'Otro' })).json().error.code).toBe('goal_closed');
  });

  it('marks an open goal whose date has passed, and lists open goals first', async () => {
    const s = await setup();
    const late = await s.create({ name: 'Nevera', targetDate: '2026-10-31' });
    const done = await s.create({ name: 'Laptop', targetDate: '2026-09-30' });
    await s.act(done.id, 'achieve');
    await s.create({ name: 'Viaje', targetDate: '2027-03-15' });
    const list = await s.list();
    expect(list.map((g: { name: string }) => g.name)).toEqual(['Nevera', 'Viaje', 'Laptop']);
    expect(list[0]).toMatchObject({ pastDate: true, monthsLeft: 0 });
    expect(list[2]).toMatchObject({ status: 'achieved', pastDate: false });
    expect((await s.get(late.id)).name).toBe('Nevera');
  });

  it('is the space’s own: outsiders cannot read it, and the history cannot be rewritten', async () => {
    const s = await setup();
    const goal = await s.create();
    await s.act(goal.id, 'pause', 'Gastos médicos');
    const outsider = await signedIn('pedro@example.com');
    expect((await request('GET', `/v1/spaces/${s.space}/goals`, undefined, outsider)).statusCode).toBe(403);
    expect((await request('GET', `/v1/spaces/${s.space}/goals/${goal.id}`, undefined, outsider)).statusCode).toBe(403);
    const other = await setup('pedro2@example.com');
    expect((await request('GET', `/v1/spaces/${other.space}/goals/${goal.id}`, undefined, other.cookie)).statusCode).toBe(404);
    const code = await t.db
      .update(goalEvents)
      .set({ reason: 'nada' })
      .then(
        () => null,
        (e: { code?: string; cause?: { code?: string } }) => e.cause?.code ?? e.code,
      );
    expect(code).toBe('UF002');
  });
});

// The test clock reads 2026-11-14.
describe('US-029 progress from the real balance, and what to set aside each month', () => {
  it('AC-06.1: when the linked savings account moves, the goal moves with it — no separate update', async () => {
    const s = await setup();
    const goal = await s.create({ linkedAccountId: s.ids.savings, targetMinor: '12000000' });
    expect(goal.progress).toEqual({ savedMinor: '0', remainingMinor: '12000000', percent: 0, reached: false });
    await s.fund('bank', '5000000');
    await s.transfer(s.ids.bank!, s.ids.savings!, '3000000');
    expect((await s.get(goal.id)).progress).toEqual({ savedMinor: '3000000', remainingMinor: '9000000', percent: 25, reached: false });
    // Taking money out lowers it just the same.
    await s.transfer(s.ids.savings!, s.ids.bank!, '600000');
    expect((await s.list())[0].progress).toMatchObject({ savedMinor: '2400000', percent: 20 });
    // The goal itself was never written to.
    expect((await s.get(goal.id)).history).toHaveLength(1);
  });

  it('a goal with no account shows no progress rather than a made-up one', async () => {
    const s = await setup();
    expect(await s.create()).toMatchObject({ progress: null, setAside: null });
  });

  it('FR-061: the monthly set-aside spreads what is missing over the months left, this one included', async () => {
    const s = await setup();
    // November 2026 through June 2027 is 8 set-asides; RD$120,000 − RD$24,000 = RD$96,000 → RD$12,000 a month.
    await s.fund('savings', '2400000');
    const goal = await s.create({ linkedAccountId: s.ids.savings, targetDate: '2027-06-30' });
    expect(goal.setAside).toEqual({ monthlyMinor: '1200000', months: 8 });
    // An uneven split rounds up, so the date is still met.
    const odd = await s.create({ name: 'Viaje', targetMinor: '100000', targetDate: '2027-01-31', linkedAccountId: s.ids.bank });
    expect(odd.setAside).toEqual({ monthlyMinor: '33334', months: 3 });
    // In the target month itself the whole remainder is due now.
    const now = await s.edit(odd.id, { targetDate: '2026-11-30' });
    expect(now.json().goal.setAside).toEqual({ monthlyMinor: '100000', months: 1 });
  });

  it('asks for nothing more once the target is reached, while paused, or after the date has passed', async () => {
    const s = await setup();
    await s.fund('savings', '13000000');
    const done = await s.create({ linkedAccountId: s.ids.savings });
    expect(done.progress).toEqual({ savedMinor: '13000000', remainingMinor: '0', percent: 100, reached: true });
    expect(done.setAside).toBeNull();
    // Reaching the target does not close the goal by itself — the person says so.
    expect(done.status).toBe('active');

    const late = await s.create({ name: 'Nevera', targetMinor: '5000000', targetDate: '2026-10-31', linkedAccountId: s.ids.bank });
    expect(late).toMatchObject({ pastDate: true, setAside: null, progress: { remainingMinor: '5000000' } });
    await s.edit(late.id, { targetDate: '2027-02-28' });
    const paused = (await s.act(late.id, 'pause', 'Esperando oferta')).json().goal;
    expect(paused).toMatchObject({ setAside: null, progress: { remainingMinor: '5000000' } });
    expect((await s.act(late.id, 'resume')).json().goal.setAside).toEqual({ monthlyMinor: '1250000', months: 4 });
  });

  it('a balance below zero counts as nothing saved, and more than the target as fully reached', () => {
    expect(measure(-50000n, 12000000n)).toEqual({ savedMinor: '-50000', remainingMinor: '12050000', percent: 0, reached: false });
    expect(measure(1n, 12000000n).percent).toBe(0);
    expect(measure(11999999n, 12000000n).percent).toBe(99);
    expect(measure(15000000n, 12000000n)).toEqual({ savedMinor: '15000000', remainingMinor: '0', percent: 100, reached: true });
  });
});

// The test clock reads 2026-11-14.
describe('US-030 an emergency fund measured in months of our own commitments', () => {
  /** RD$40,000 a month: rent 25,000 + loan instalment 10,000 + insurance 36,000 a year + streaming 1,000 twice a month. */
  async function fortyThousand(s: Awaited<ReturnType<typeof setup>>) {
    await s.bill({});
    await s.borrow({ minimumPaymentMinor: '1000000', paymentDay: 20 });
    await s.bill({ payee: 'Seguro', kind: 'recurring_bill', amountMinor: '3600000', cadence: 'yearly', dayOfMonth: undefined });
    await s.bill({ payee: 'Streaming', kind: 'subscription', amountMinor: '100000', cadence: 'twice_monthly', dayOfMonth: undefined });
    // Not monthly commitments: a one-off, a cancelled subscription, and a bill that has not started.
    await s.bill({ payee: 'Inscripción', kind: 'one_off', amountMinor: '5000000', cadence: undefined, dayOfMonth: undefined, startsOn: '2026-12-10' });
    const gym = await s.bill({ payee: 'Gimnasio', kind: 'subscription', amountMinor: '300000' });
    const stopped = await request('POST', `/v1/spaces/${s.space}/obligations/${gym.id}/stop`, { endsOn: '2026-11-10' }, s.cookie);
    if (stopped.statusCode !== 200) throw new Error(stopped.body);
    await s.bill({ payee: 'Colegio', amountMinor: '800000', startsOn: '2027-01-01' });
  }

  it('AC-06.2: RD$40,000 a month of commitments, 3 months → RD$120,000, and the sum shows how', async () => {
    const s = await setup();
    await fortyThousand(s);
    const res = await s.emergency({ linkedAccountId: s.ids.savings });
    expect(res.statusCode).toBe(201);
    const fund = res.json().goal;
    expect(fund).toMatchObject({ kind: 'emergency_fund', months: 3, targetMinor: '12000000' });
    expect(fund.derivation.months).toBe(3);
    expect(fund.derivation.monthlyMinor).toBe('4000000');
    expect(fund.derivation.lines.map((l: { payee: string; monthlyMinor: string }) => [l.payee, l.monthlyMinor])).toEqual([
      ['Alquiler', '2500000'],
      ['Banco Popular', '1000000'],
      ['Seguro', '300000'],
      ['Streaming', '200000'],
    ]);
    expect(await s.commitments()).toEqual({ monthlyMinor: fund.derivation.monthlyMinor, lines: fund.derivation.lines });
  });

  it('follows the commitments: a new bill raises the target, more months raise it too', async () => {
    const s = await setup();
    await fortyThousand(s);
    const fund = (await s.emergency()).json().goal;
    await s.bill({ payee: 'Internet', amountMinor: '250000' });
    expect((await s.get(fund.id)).targetMinor).toBe('12750000');
    const six = (await s.edit(fund.id, { months: 6 })).json().goal;
    expect(six).toMatchObject({ months: 6, targetMinor: '25500000' });
    expect(six.history[1]).toMatchObject({ kind: 'edited', changes: { months: [3, 6] } });
  });

  it('cannot be set before any commitment is recorded, and its amount cannot be typed over', async () => {
    const s = await setup();
    const none = await s.emergency();
    expect(none.statusCode).toBe(409);
    expect(none.json().error.code).toBe('no_commitments');
    await s.bill({});
    expect((await s.emergency({ targetMinor: '100' })).statusCode).toBe(400);
    expect((await s.emergency({ months: 0 })).statusCode).toBe(400);
    expect((await s.emergency({ months: 25 })).statusCode).toBe(400);
    const fund = (await s.emergency()).json().goal;
    expect((await s.edit(fund.id, { targetMinor: '100' })).json().error.code).toBe('target_derived');
    const custom = await s.create();
    expect((await s.edit(custom.id, { months: 3 })).json().error.code).toBe('not_emergency_fund');
    expect((await s.add({ months: 3 })).statusCode).toBe(400);
  });

  it('one open emergency fund per space; a second waits until the first is closed', async () => {
    const s = await setup();
    await s.bill({});
    const first = (await s.emergency()).json().goal;
    const second = await s.emergency({ name: 'Otro fondo' });
    expect(second.statusCode).toBe(409);
    expect(second.json().error).toMatchObject({ code: 'emergency_fund_exists', details: { goalId: first.id } });
    await s.act(first.id, 'abandon');
    const replacement = (await s.emergency({ name: 'Otro fondo' })).json().goal;
    expect((await s.act(first.id, 'reopen')).json().error.code).toBe('emergency_fund_exists');
    expect(replacement.targetMinor).toBe('7500000');
  });

  it('progress and the monthly set-aside work against the derived target', async () => {
    const s = await setup();
    await fortyThousand(s);
    await s.fund('savings', '3000000');
    const fund = (await s.emergency({ linkedAccountId: s.ids.savings })).json().goal;
    // RD$120,000 − RD$30,000 over Nov 2026 … Nov 2027 (13 set-asides).
    expect(fund.progress).toMatchObject({ savedMinor: '3000000', percent: 25 });
    expect(fund.setAside).toEqual({ monthlyMinor: '692308', months: 13 });
  });

  it('brings each cadence to an average month, and leaves out what is not a running monthly commitment', () => {
    expect(monthlyEquivalent(2500000n, 'monthly')).toBe(2500000n);
    expect(monthlyEquivalent(100000n, 'twice_monthly')).toBe(200000n);
    expect(monthlyEquivalent(100000n, 'biweekly')).toBe(216667n);
    expect(monthlyEquivalent(3600000n, 'yearly')).toBe(300000n);
    const row = { kind: 'recurring_bill' as const, cadence: 'monthly' as const, amountMinor: 100n, startsOn: '2026-01-01', endsOn: null, debtSettled: false };
    const out = committedOutflows(
      [
        { ...row, id: 'a', payee: 'Luz' },
        { ...row, id: 'b', payee: 'Préstamo pagado', kind: 'instalment_plan', debtSettled: true },
        { ...row, id: 'c', payee: 'Ana', kind: 'informal' },
        { ...row, id: 'd', payee: 'Termina hoy', endsOn: '2026-11-14' },
      ],
      '2026-11-14',
    );
    expect(out.lines.map((l) => l.payee)).toEqual(['Luz', 'Termina hoy']);
    expect(out.monthlyMinor).toBe('200');
  });
});
