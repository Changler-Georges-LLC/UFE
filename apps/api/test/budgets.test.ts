import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { memberships, users } from '../src/db/schema';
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
const freshKey = () => `budget-test-${++keys}-0000`;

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

type Line = { categoryAccountId: string; budgetMinor: string; carriedInMinor: string; availableMinor: string; actualMinor: string; remainingMinor: string; rollover: boolean };

async function setup(email = 'rosa@example.com') {
  const cookie = await signedIn(email);
  const space: string = (await request('GET', '/v1/auth/session', undefined, cookie)).json().activeSpaceId;
  const ids: Record<string, string> = Object.fromEntries(
    ((await request('GET', `/v1/spaces/${space}/accounts`, undefined, cookie)).json().accounts as { id: string; templateKey: string }[]).map(
      (a) => [a.templateKey, a.id],
    ),
  );
  const budget = (month: string, key: string, amountMinor: string, rollover?: boolean) =>
    request('PUT', `/v1/spaces/${space}/budgets/${month}/${ids[key]}`, { amountMinor, ...(rollover === undefined ? {} : { rollover }) }, cookie);
  const spend = async (key: string, amountMinor: string, spentOn = '2026-11-10') => {
    const res = await request(
      'POST',
      `/v1/spaces/${space}/spending`,
      { spentOn, paymentAccountId: ids.bank, totalMinor: amountMinor, lines: [{ categoryAccountId: ids[key], weight: 1 }] },
      cookie,
      freshKey(),
    );
    if (res.statusCode !== 201) throw new Error(res.body);
    return res.json().spend;
  };
  const read = async (month = '2026-11') => (await request('GET', `/v1/spaces/${space}/budgets?month=${month}`, undefined, cookie)).json();
  const line = async (key: string, month = '2026-11'): Promise<Line | undefined> =>
    (await read(month)).lines.find((l: Line) => l.categoryAccountId === ids[key]);
  return { cookie, space, ids, budget, spend, read, line };
}

describe('US-022 a budget against what was actually spent', () => {
  it('AC-04.6: budget, committed, discretionary and actual appear as separate figures', async () => {
    const s = await setup();
    expect((await s.budget('2026-11', 'food', '1000000')).statusCode).toBe(200);
    await s.budget('2026-11', 'transport', '300000');
    await s.spend('food', '350000');
    const month = await s.read();
    expect(month.month).toBe('2026-11');
    expect(month.totals).toEqual({
      budgetMinor: '1300000',
      carriedInMinor: '0',
      committedMinor: '0',
      discretionaryMinor: '1300000',
      actualMinor: '350000',
      remainingMinor: '950000',
      unbudgetedMinor: '0',
    });
    // With no obligations this month, committed is a real zero and discretionary is the whole budget.
    expect(month.committed).toEqual({ connected: true });
    expect(month.lines[0]).toEqual({
      categoryAccountId: s.ids.food,
      budgetMinor: '1000000',
      carriedInMinor: '0',
      availableMinor: '1000000',
      actualMinor: '350000',
      remainingMinor: '650000',
      committedMinor: '0',
      rollover: false,
    });
  });

  it('actual is what the ledger says: refunds and reversals net out, manual entries count', async () => {
    const s = await setup();
    await s.budget('2026-11', 'food', '1000000');
    const big = await s.spend('food', '150000');
    await request('POST', `/v1/spaces/${s.space}/refunds`, { spendId: big.id, refundedOn: '2026-11-12', totalMinor: '50000' }, s.cookie, freshKey());
    const wrong = await s.spend('food', '999900');
    await request('POST', `/v1/spaces/${s.space}/entries/${wrong.entryId}/reversal`, { reason: 'duplicate' }, s.cookie, freshKey());
    await request(
      'POST',
      `/v1/spaces/${s.space}/entries`,
      {
        date: '2026-11-11',
        description: 'Colmado',
        lines: [
          { accountId: s.ids.food, direction: 'debit', amountMinor: '20000' },
          { accountId: s.ids.cash, direction: 'credit', amountMinor: '20000' },
        ],
      },
      s.cookie,
      freshKey(),
    );
    expect((await s.line('food'))!.actualMinor).toBe('120000');
  });

  it('overspending shows as a negative remainder, never hidden', async () => {
    const s = await setup();
    await s.budget('2026-11', 'food', '100000');
    await s.spend('food', '130000');
    expect((await s.line('food'))!.remainingMinor).toBe('-30000');
  });

  it('spending with no budget is listed apart, payroll deductions included', async () => {
    const s = await setup();
    await s.budget('2026-11', 'food', '100000');
    await s.spend('health', '45000');
    await request(
      'POST',
      `/v1/spaces/${s.space}/payslips`,
      {
        employer: 'Colegio',
        payDate: '2026-11-01',
        grossMinor: '5000000',
        deductions: [{ type: 'income_tax', name: 'ISR', amountMinor: '20000' }],
        depositAccountId: s.ids.bank,
      },
      s.cookie,
      freshKey(),
    );
    const month = await s.read();
    expect(month.unbudgeted).toEqual([
      { categoryAccountId: s.ids.health, actualMinor: '45000' },
      { categoryAccountId: s.ids.income_tax, actualMinor: '20000' },
    ]);
    expect(month.totals.unbudgetedMinor).toBe('65000');
    expect(month.totals.actualMinor).toBe('0');
  });

  it('without a month it is the current one', async () => {
    const s = await setup();
    expect((await request('GET', `/v1/spaces/${s.space}/budgets`, undefined, s.cookie)).json().month).toBe('2026-11');
  });
});

describe('FR-046 unused money stays put unless rollover is on', () => {
  it('by default nothing carries into the next month', async () => {
    const s = await setup();
    await s.budget('2026-10', 'food', '100000');
    await s.spend('food', '40000', '2026-10-15');
    await s.budget('2026-11', 'food', '100000');
    expect(await s.line('food')).toMatchObject({ carriedInMinor: '0', availableMinor: '100000' });
  });

  it('with rollover, what was left carries — even into a month with no budget yet', async () => {
    const s = await setup();
    await s.budget('2026-10', 'food', '100000', true);
    await s.spend('food', '40000', '2026-10-15');
    expect(await s.line('food')).toMatchObject({ budgetMinor: '0', carriedInMinor: '60000', availableMinor: '60000' });
    await s.budget('2026-11', 'food', '100000');
    expect(await s.line('food')).toMatchObject({ budgetMinor: '100000', carriedInMinor: '60000', availableMinor: '160000' });
  });

  it('carries along a chain of months, and never carries an overspend', async () => {
    const s = await setup();
    await s.budget('2026-09', 'food', '100000', true);
    await s.budget('2026-10', 'food', '100000', true);
    await s.spend('food', '50000', '2026-10-15');
    // September left 1,000 → October had 2,000 and spent 500 → 1,500 carries into November.
    expect((await s.line('food'))!.carriedInMinor).toBe('150000');

    await s.budget('2026-10', 'transport', '10000', true);
    await s.spend('transport', '30000', '2026-10-20');
    expect(await s.line('transport')).toBeUndefined();
  });

  it('changing an amount keeps the rollover choice unless it is given', async () => {
    const s = await setup();
    await s.budget('2026-11', 'food', '100000', true);
    await s.budget('2026-11', 'food', '120000');
    expect(await s.line('food')).toMatchObject({ budgetMinor: '120000', rollover: true });
    await s.budget('2026-11', 'food', '120000', false);
    expect((await s.line('food'))!.rollover).toBe(false);
  });
});

describe('setting, removing and copying budgets', () => {
  it('a zero budget is allowed; a removed budget is gone; removing again is not found', async () => {
    const s = await setup();
    await s.budget('2026-11', 'food', '0');
    expect((await s.line('food'))!.budgetMinor).toBe('0');
    expect((await request('DELETE', `/v1/spaces/${s.space}/budgets/2026-11/${s.ids.food}`, undefined, s.cookie)).statusCode).toBe(200);
    expect(await s.line('food')).toBeUndefined();
    const again = await request('DELETE', `/v1/spaces/${s.space}/budgets/2026-11/${s.ids.food}`, undefined, s.cookie);
    expect(again.json().error.code).toBe('budget_not_found');
  });

  it('copies last month into this one, leaving what is already set', async () => {
    const s = await setup();
    await s.budget('2026-10', 'food', '100000', true);
    await s.budget('2026-10', 'transport', '30000');
    await s.budget('2026-11', 'food', '150000');
    const res = await request('POST', `/v1/spaces/${s.space}/budgets/2026-11/copy`, undefined, s.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json().copied).toBe(1);
    expect(await s.line('food')).toMatchObject({ budgetMinor: '150000' });
    expect(await s.line('transport')).toMatchObject({ budgetMinor: '30000', rollover: false });
  });

  it('refuses a bad month, a non-expense category, a group, a negative or decimal amount', async () => {
    const s = await setup();
    expect((await request('PUT', `/v1/spaces/${s.space}/budgets/2026-13/${s.ids.food}`, { amountMinor: '100' }, s.cookie)).statusCode).toBe(400);
    expect((await s.budget('2026-11', 'salary', '100')).json().error.code).toBe('account_not_expense');
    expect((await s.budget('2026-11', 'group_expense', '100')).json().error.code).toBe('account_not_postable');
    for (const amount of ['-1', '10.50', '']) {
      expect((await s.budget('2026-11', 'food', amount)).statusCode, amount).toBe(400);
    }
    expect((await request('GET', `/v1/spaces/${s.space}/budgets?month=noviembre`, undefined, s.cookie)).statusCode).toBe(400);
    const other = await setup('pedro2@example.com');
    const foreign = await request('PUT', `/v1/spaces/${s.space}/budgets/2026-11/${other.ids.food}`, { amountMinor: '100' }, s.cookie);
    expect(foreign.json().error.code).toBe('account_not_found');
  });

  it('a viewer reads the budget but cannot set it; an outsider sees nothing', async () => {
    const s = await setup();
    const casa = (await request('POST', '/v1/spaces', { kind: 'household', name: 'Casa' }, s.cookie)).json().space.id;
    const food = (
      (await request('GET', `/v1/spaces/${casa}/accounts`, undefined, s.cookie)).json().accounts as { id: string; templateKey: string }[]
    ).find((a) => a.templateKey === 'food')!.id;
    await request('PUT', `/v1/spaces/${casa}/budgets/2026-11/${food}`, { amountMinor: '500000' }, s.cookie);
    const viewer = await signedIn('luis@example.com');
    const [user] = await t.db.select().from(users).where(eq(users.email, 'luis@example.com'));
    await t.db.insert(memberships).values({ spaceId: casa, userId: user!.id, role: 'viewer' });
    const seen = await request('GET', `/v1/spaces/${casa}/budgets?month=2026-11`, undefined, viewer);
    expect(seen.statusCode).toBe(200);
    expect(seen.json().totals.budgetMinor).toBe('500000');
    expect((await request('PUT', `/v1/spaces/${casa}/budgets/2026-11/${food}`, { amountMinor: '1' }, viewer)).statusCode).toBe(403);
    const outsider = await signedIn('pedro@example.com');
    expect((await request('GET', `/v1/spaces/${casa}/budgets`, undefined, outsider)).statusCode).toBe(403);
  });
});
