import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { incomeRecords, journalEntries } from '../src/db/schema';
import { median } from '../src/income/income.service';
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
const freshKey = () => `income-test-${++keys}-0000`;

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
  const receive = async (source: string, receivedOn: string, amountMinor: string, extra: Record<string, unknown> = {}) => {
    const res = await request(
      'POST',
      `/v1/spaces/${space}/income`,
      { source, receivedOn, amountMinor, depositAccountId: ids.bank, ...extra },
      cookie,
      freshKey(),
    );
    if (res.statusCode !== 201) throw new Error(res.body);
    return res.json().income;
  };
  const months = async (query = '') => (await request('GET', `/v1/spaces/${space}/income/months${query}`, undefined, cookie)).json();
  return { cookie, space, ids, balances, receive, months };
}

// The test clock reads 2026-11-14, so November is the month in progress.
describe('US-018 income from several sources', () => {
  it('records where it came from and posts it to "Trabajo independiente" by default', async () => {
    const s = await setup();
    const income = await s.receive('Agencia Caribe', '2026-11-03', '4500000');
    expect(income).toMatchObject({
      source: 'Agencia Caribe',
      receivedOn: '2026-11-03',
      reliability: 'received',
      amountMinor: '4500000',
      categoryAccountId: s.ids.freelance_income,
      depositAccountId: s.ids.bank,
      note: null,
      reversalEntryId: null,
    });
    const b = await s.balances();
    expect(b.bank).toBe('4500000');
    expect(b.freelance_income).toBe('4500000');
    const entry = (await request('GET', `/v1/spaces/${s.space}/entries/${income.entryId}`, undefined, s.cookie)).json().entry;
    expect(entry.description).toBe('Ingreso · Agencia Caribe');
    expect(entry.lines).toEqual([
      { lineNo: 1, accountId: s.ids.bank, direction: 'debit', amountMinor: '4500000' },
      { lineNo: 2, accountId: s.ids.freelance_income, direction: 'credit', amountMinor: '4500000' },
    ]);
  });

  it('FR-048: a one-off is flagged; it is still money received, so it is available', async () => {
    const s = await setup();
    const bonus = await s.receive('Venta del carro viejo', '2026-11-10', '25000000', {
      nonRecurring: true,
      categoryAccountId: s.ids.other_income,
      note: 'Toyota 2009',
    });
    expect(bonus.reliability).toBe('non_recurring');
    expect(bonus.note).toBe('Toyota 2009');
    const money = (await request('GET', `/v1/spaces/${s.space}/available-money`, undefined, s.cookie)).json();
    expect(money.totalMinor).toBe('25000000');
  });

  it('lists the newest first', async () => {
    const s = await setup();
    await s.receive('Cliente A', '2026-10-01', '100000');
    await s.receive('Cliente B', '2026-11-01', '200000');
    const list = (await request('GET', `/v1/spaces/${s.space}/income`, undefined, s.cookie)).json().income;
    expect(list.map((i: { source: string }) => i.source)).toEqual(['Cliente B', 'Cliente A']);
  });

  it('groups sources however the name was typed, largest first, payslips included', async () => {
    const s = await setup();
    await s.receive('Agencia Caribe', '2026-08-05', '1000000');
    await s.receive('Agencia Caribe', '2026-09-05', '2000000');
    await s.receive('agencia caribe ', '2026-10-05', '3000000');
    await s.receive('Tienda Luz', '2026-10-20', '800000');
    await s.receive('Tienda Luz', '2026-11-02', '500000', { nonRecurring: true });
    await request(
      'POST',
      `/v1/spaces/${s.space}/payslips`,
      { employer: 'Colegio San Juan', payDate: '2026-10-30', grossMinor: '2000000', deductions: [], depositAccountId: s.ids.bank },
      s.cookie,
      freshKey(),
    );
    const { sources } = await s.months();
    expect(sources).toEqual([
      // Typed "Agencia Caribe" twice and "agencia caribe" once: the usual spelling is shown.
      { source: 'Agencia Caribe', totalMinor: '6000000', nonRecurringMinor: '0', count: 3, lastReceivedOn: '2026-10-05' },
      { source: 'Colegio San Juan', totalMinor: '2000000', nonRecurringMinor: '0', count: 1, lastReceivedOn: '2026-10-30' },
      { source: 'Tienda Luz', totalMinor: '1300000', nonRecurringMinor: '500000', count: 2, lastReceivedOn: '2026-11-02' },
    ]);
  });
});

describe('a good month is not mistaken for a trend', () => {
  it('returns twelve months, oldest first, with the current one in progress', async () => {
    const s = await setup();
    const { months } = await s.months();
    expect(months).toHaveLength(12);
    expect(months[0].month).toBe('2025-12');
    expect(months[11]).toEqual({ month: '2026-11', recurringMinor: '0', nonRecurringMinor: '0', inProgress: true });
    expect(months.filter((m: { inProgress: boolean }) => m.inProgress)).toHaveLength(1);
  });

  it('a one-off bonus moves neither the typical month nor this month, unless asked', async () => {
    const s = await setup();
    await s.receive('Agencia Caribe', '2026-08-10', '4000000');
    await s.receive('Agencia Caribe', '2026-09-10', '5000000');
    await s.receive('Agencia Caribe', '2026-10-10', '4500000');
    await s.receive('Premio de diseño', '2026-10-20', '20000000', { nonRecurring: true });
    await s.receive('Agencia Caribe', '2026-11-10', '3000000');
    await s.receive('Bono de fin de año', '2026-11-12', '10000000', { nonRecurring: true });

    const plain = await s.months();
    expect(plain.includesNonRecurring).toBe(false);
    expect(plain.typical).toEqual({ medianMinor: '4500000', averageMinor: '4500000', monthsConsidered: 3, reason: null });
    // RD$130,000 arrived this month, but only RD$30,000 is the usual kind: RD$15,000 under typical.
    expect(plain.thisMonth).toEqual({ minor: '3000000', vsTypicalMinor: '-1500000' });
    const october = plain.months.find((m: { month: string }) => m.month === '2026-10');
    expect(october).toEqual({ month: '2026-10', recurringMinor: '4500000', nonRecurringMinor: '20000000', inProgress: false });

    const all = await s.months('?include=non_recurring');
    expect(all.includesNonRecurring).toBe(true);
    expect(all.typical.medianMinor).toBe('5000000');
    expect(all.typical.averageMinor).toBe('11166666');
    expect(all.thisMonth).toEqual({ minor: '13000000', vsTypicalMinor: '8000000' });
  });

  it('the median keeps one huge month from pulling "usual" up', async () => {
    const s = await setup();
    for (const [date, amount] of [
      ['2026-06-10', '4000000'],
      ['2026-07-10', '4200000'],
      ['2026-08-10', '30000000'],
      ['2026-09-10', '3800000'],
      ['2026-10-10', '4100000'],
    ] as const) {
      await s.receive('Cliente', date, amount);
    }
    const { typical } = await s.months();
    expect(typical.medianMinor).toBe('4100000');
    expect(typical.averageMinor).toBe('9220000');
  });

  it('a month with no income counts as zero once history has started', async () => {
    const s = await setup();
    await s.receive('Cliente', '2026-08-10', '4000000');
    await s.receive('Cliente', '2026-10-10', '5000000');
    const { typical, months } = await s.months();
    expect(months.find((m: { month: string }) => m.month === '2026-09').recurringMinor).toBe('0');
    expect(typical).toMatchObject({ medianMinor: '4000000', monthsConsidered: 3 });
  });

  it('months before the first income are not zeros; under three finished months, it says so', async () => {
    const s = await setup();
    await s.receive('Cliente', '2026-09-10', '4000000');
    await s.receive('Cliente', '2026-10-10', '5000000');
    const { typical, thisMonth } = await s.months();
    expect(typical).toEqual({ medianMinor: null, averageMinor: null, monthsConsidered: 2, reason: 'not_enough_history' });
    expect(thisMonth).toEqual({ minor: '0', vsTypicalMinor: null });
  });

  it('a payslip counts as recurring income at its gross', async () => {
    const s = await setup();
    await request(
      'POST',
      `/v1/spaces/${s.space}/payslips`,
      {
        employer: 'Colegio San Juan',
        payDate: '2026-11-01',
        grossMinor: '5000000',
        deductions: [{ type: 'health', name: 'SFS', amountMinor: '152000' }],
        depositAccountId: s.ids.bank,
      },
      s.cookie,
      freshKey(),
    );
    const { months } = await s.months();
    expect(months[11].recurringMinor).toBe('5000000');
  });

  it('a reversed record counts nowhere, and shows as reversed', async () => {
    const s = await setup();
    const wrong = await s.receive('Cliente', '2026-11-05', '9900000');
    const rev = await request(
      'POST',
      `/v1/spaces/${s.space}/entries/${wrong.entryId}/reversal`,
      { reason: 'wrong_amount' },
      s.cookie,
      freshKey(),
    );
    expect(rev.statusCode).toBe(201);
    const view = await s.months();
    expect(view.months[11].recurringMinor).toBe('0');
    expect(view.sources).toEqual([]);
    const list = (await request('GET', `/v1/spaces/${s.space}/income`, undefined, s.cookie)).json().income;
    expect(list[0].reversalEntryId).toBe(rev.json().entry.id);
    expect((await s.balances()).bank).toBe('0');
  });

  it('refuses a window under three months or an unknown include', async () => {
    const s = await setup();
    for (const q of ['?months=2', '?months=40', '?include=expected']) {
      const res = await request('GET', `/v1/spaces/${s.space}/income/months${q}`, undefined, s.cookie);
      expect(res.statusCode, q).toBe(400);
    }
    expect((await s.months('?months=6')).months).toHaveLength(6);
  });

  it('median halves the two middles of an even count, in whole minor units', () => {
    expect(median([])).toBeNull();
    expect(median([5n])).toBe(5n);
    expect(median([1n, 4n])).toBe(2n);
    expect(median([9n, 1n, 4n, 6n])).toBe(5n);
  });
});

describe('income that cannot be right is refused', () => {
  it('into a card, into an expense, or credited to an expense', async () => {
    const s = await setup();
    const post = (body: Record<string, unknown>) =>
      request(
        'POST',
        `/v1/spaces/${s.space}/income`,
        { source: 'Cliente', receivedOn: '2026-11-01', amountMinor: '1000', depositAccountId: s.ids.bank, ...body },
        s.cookie,
        freshKey(),
      );
    expect((await post({ depositAccountId: s.ids.credit_card })).json().error.code).toBe('account_not_money');
    expect((await post({ depositAccountId: s.ids.food })).json().error.code).toBe('account_not_money');
    expect((await post({ categoryAccountId: s.ids.food })).json().error.code).toBe('account_not_income');
    expect((await post({ categoryAccountId: s.ids.group_income })).json().error.code).toBe('account_not_postable');
    for (const bad of [{ source: ' ' }, { amountMinor: '0' }, { amountMinor: '10.5' }, { receivedOn: 'ayer' }, { nonRecurring: 'sí' }]) {
      const res = await post(bad);
      expect(res.statusCode, JSON.stringify(bad)).toBe(400);
      expect(res.json().error.code).toBe('validation_failed');
    }
    expect(await t.db.select().from(incomeRecords)).toHaveLength(0);
    expect(await t.db.select().from(journalEntries)).toHaveLength(0);
  });

  it('belongs to the personal space', async () => {
    const s = await setup();
    const casa = (await request('POST', '/v1/spaces', { kind: 'household', name: 'Casa' }, s.cookie)).json().space.id;
    const bank = (
      (await request('GET', `/v1/spaces/${casa}/accounts`, undefined, s.cookie)).json().accounts as { id: string; templateKey: string }[]
    ).find((a) => a.templateKey === 'household_bank')!.id;
    const res = await request(
      'POST',
      `/v1/spaces/${casa}/income`,
      { source: 'Cliente', receivedOn: '2026-11-01', amountMinor: '1000', depositAccountId: bank },
      s.cookie,
      freshKey(),
    );
    expect(res.json().error.code).toBe('income_personal_only');
  });

  it('replays the same key and body; refuses the key with another body; outsiders see nothing', async () => {
    const s = await setup();
    const key = freshKey();
    const body = { source: 'Cliente', receivedOn: '2026-11-01', amountMinor: '1000', depositAccountId: s.ids.bank };
    const first = await request('POST', `/v1/spaces/${s.space}/income`, body, s.cookie, key);
    const again = await request('POST', `/v1/spaces/${s.space}/income`, body, s.cookie, key);
    expect(again.json().income).toEqual(first.json().income);
    const other = await request('POST', `/v1/spaces/${s.space}/income`, { ...body, amountMinor: '2000' }, s.cookie, key);
    expect(other.json().error.code).toBe('idempotency_key_reused');
    expect(await t.db.select().from(incomeRecords)).toHaveLength(1);

    const outsider = await signedIn('pedro@example.com');
    expect((await request('GET', `/v1/spaces/${s.space}/income`, undefined, outsider)).statusCode).toBe(403);
    expect((await request('GET', `/v1/spaces/${s.space}/income/months`, undefined, outsider)).statusCode).toBe(403);
  });

  it('a recorded income cannot be changed', async () => {
    const s = await setup();
    await s.receive('Cliente', '2026-11-01', '1000');
    const err = await t.db
      .update(incomeRecords)
      .set({ amountMinor: 2n })
      .then(
        () => null,
        (e: { code?: string; cause?: { code?: string } }) => e.cause?.code ?? e.code,
      );
    expect(err).toBe('UF002');
  });

  it('every new personal chart has "Trabajo independiente"', async () => {
    const s = await setup();
    expect(s.ids.freelance_income).toBeDefined();
  });
});
