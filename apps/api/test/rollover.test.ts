import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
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
const freshKey = () => `rollover-test-${++keys}-0000`;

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

type Acc = { id: string; templateKey: string | null; balanceMinor: string };

type Row = { id: string; templateKey: string | null; group: string; openingMinor: string; movementMinor: string; closingMinor: string };

async function space(kind: 'business' | 'personal', email = 'dona@example.com') {
  const cookie = await signedIn(email);
  const id: string =
    kind === 'business'
      ? (await request('POST', '/v1/spaces', { kind: 'business', name: 'Colmado Doña Rosa' }, cookie)).json().space.id
      : (await request('GET', '/v1/spaces', undefined, cookie)).json().spaces[0].id;
  const list = async (): Promise<Acc[]> => (await request('GET', `/v1/spaces/${id}/accounts`, undefined, cookie)).json().accounts;
  const ids = Object.fromEntries((await list()).filter((a) => a.templateKey).map((a) => [a.templateKey, a.id])) as Record<string, string>;
  const post = async (path: string, body: Record<string, unknown>) => {
    const res = await request('POST', `/v1/spaces/${id}/${path}`, body, cookie, freshKey());
    if (res.statusCode >= 300) throw new Error(`${path}: ${res.body}`);
    return res.json();
  };
  const rollover = async (month: string) => (await request('GET', `/v1/spaces/${id}/periods/rollover?month=${month}`, undefined, cookie)).json().rollover;
  return { cookie, id, ids, list, post, rollover };
}

/** A small deterministic generator, so a failing sequence can be replayed from its seed. */
function prng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

function sameAtBoundary(october: { accounts: Row[] }, november: { accounts: Row[] }) {
  const closing = new Map(october.accounts.map((a) => [a.id, a.closingMinor]));
  const opening = new Map(november.accounts.map((a) => [a.id, a.openingMinor]));
  // Every account that closed October with something opens November with exactly that, and the other way round.
  for (const [id, c] of closing) expect({ id, opening: opening.get(id) ?? '0' }).toEqual({ id, opening: c });
  for (const [id, o] of opening) expect({ id, closing: closing.get(id) ?? '0' }).toEqual({ id, closing: o });
}

// The test clock reads 2026-11-14.
describe('US-052 what a month carries into the next', () => {
  it('AC-10.1: November opens with exactly what October closed — every account, receivable, payable and loan', async () => {
    const b = await space('business');
    const loan = await b.post('debts', { lender: 'Banco Popular', principalMinor: '20000000', annualRateBps: 1800, startsOn: '2026-10-01', receivedIntoAccountId: b.ids.bank });
    await b.post(`debts/${loan.debt.id}/repayments`, { paymentAccountId: b.ids.bank, paidOn: '2026-10-31', totalMinor: '1000000' });
    const customer = (await b.post('customers', { name: 'Ferretería Juan' })).customer.id;
    const invoice = (await b.post('sales', { kind: 'credit', customerId: customer, soldOn: '2026-10-20', lines: [{ description: 'Cemento', quantity: '10', unitPriceMinor: '50000' }] })).sale;
    await b.post(`sales/${invoice.id}/payments`, { amountMinor: '200000', moneyAccountId: b.ids.cash_register, paidOn: '2026-10-31' });
    await b.post(`sales/${invoice.id}/payments`, { amountMinor: '100000', moneyAccountId: b.ids.bank, paidOn: '2026-11-01' });
    await b.post('sales', { kind: 'cash', moneyAccountId: b.ids.cash_register, soldOn: '2026-11-01', lines: [{ description: 'Arroz', quantity: '3', unitPriceMinor: '8000' }] });
    const supplier = (await b.post('suppliers', { name: 'Distribuidora Corripio' })).supplier.id;
    const bill = (await b.post('bills', { supplierId: supplier, billedOn: '2026-10-31', lines: [{ description: 'Mercancía', amountMinor: '300000', expenseAccountId: b.ids.other_expense }] })).bill;
    await b.post(`bills/${bill.id}/payments`, { amountMinor: '120000', moneyAccountId: b.ids.bank, paidOn: '2026-11-01' });

    const october = await b.rollover('2026-10');
    const november = await b.rollover('2026-11');
    expect(october).toMatchObject({ month: '2026-10', openingOn: '2026-10-01', closingOn: '2026-10-31', complete: true, nextMonth: '2026-11' });
    expect(november).toMatchObject({ openingOn: '2026-11-01', closingOn: '2026-11-14', complete: false });
    sameAtBoundary(october, november);

    const at = (view: { accounts: Row[] }, key: string) => view.accounts.find((a) => a.id === b.ids[key] || a.templateKey === key);
    // Receivable: RD$5,000 invoiced, RD$2,000 received on 31 October — RD$3,000 carried, as the ageing says.
    expect(at(october, 'receivables')).toMatchObject({ group: 'owed_to_you', closingMinor: '300000' });
    const ageing = (await request('GET', `/v1/spaces/${b.id}/receivables/ageing?asOf=2026-10-31`, undefined, b.cookie)).json();
    expect(ageing.totals.all).toBe('300000');
    expect(at(november, 'receivables')).toMatchObject({ openingMinor: '300000', movementMinor: '-100000', closingMinor: '200000' });
    // Payable: the bill of 31 October carried whole into November, then part paid.
    expect(at(october, 'payables')).toMatchObject({ group: 'owed_by_you', closingMinor: '300000' });
    expect(at(november, 'payables')).toMatchObject({ openingMinor: '300000', closingMinor: '180000' });
    // Loan: what the October repayment left as principal is what November owes, and what the debt itself says.
    const loanAccount = october.accounts.find((a: Row) => a.id === loan.debt.liabilityAccountId);
    const outstanding = (await request('GET', `/v1/spaces/${b.id}/debts/${loan.debt.id}`, undefined, b.cookie)).json().debt.outstandingMinor;
    expect(loanAccount).toMatchObject({ group: 'owed_by_you', closingMinor: outstanding });
    expect(november.accounts.find((a: Row) => a.id === loan.debt.liabilityAccountId)).toMatchObject({ openingMinor: outstanding, movementMinor: '0' });
    // The position carried is the same figure on both sides of the boundary.
    expect(november.position.openingMinor).toBe(october.position.closingMinor);
    expect(november.carry.map((c: { group: string; openingMinor: string }) => [c.group, c.openingMinor])).toEqual(
      october.carry.map((c: { group: string; closingMinor: string }) => [c.group, c.closingMinor]),
    );
  });

  it('FR-105: holds across 25 seeded sequences of entries landing on both sides of the boundary', async () => {
    const b = await space('business');
    const money = [b.ids.cash_register, b.ids.bank];
    const others = [b.ids.sales, b.ids.rent, b.ids.utilities, b.ids.owner_capital, b.ids.loans, b.ids.other_expense];
    for (let seed = 1; seed <= 25; seed++) {
      const rand = prng(seed);
      const day = 25 + Math.floor(rand() * 14); // 25 October to 7 November
      const date = day <= 31 ? `2026-10-${day}` : `2026-11-0${day - 31}`;
      const amount = String(1 + Math.floor(rand() * 500000));
      const from = money[Math.floor(rand() * money.length)]!;
      const to = rand() < 0.3 ? money.find((m) => m !== from)! : others[Math.floor(rand() * others.length)]!;
      const debitFrom = rand() < 0.5;
      await b.post('entries', {
        date,
        description: `Secuencia ${seed}`,
        lines: [
          { accountId: debitFrom ? from : to, direction: 'debit', amountMinor: amount },
          { accountId: debitFrom ? to : from, direction: 'credit', amountMinor: amount },
        ],
      });
      sameAtBoundary(await b.rollover('2026-10'), await b.rollover('2026-11'));
    }
    // September closes into October the same way, including the empty months before any entry.
    sameAtBoundary(await b.rollover('2026-09'), await b.rollover('2026-10'));
  });

  it('splits the change in position into what was earned or spent, in a personal space too', async () => {
    const p = await space('personal', 'ana@example.com');
    await p.post('entries', {
      date: '2026-10-28',
      description: 'Salario',
      lines: [
        { accountId: p.ids.cash, direction: 'debit', amountMinor: '4000000' },
        { accountId: p.ids.salary, direction: 'credit', amountMinor: '4000000' },
      ],
    });
    await p.post('entries', {
      date: '2026-11-03',
      description: 'Supermercado',
      lines: [
        { accountId: p.ids.food, direction: 'debit', amountMinor: '650000' },
        { accountId: p.ids.cash, direction: 'credit', amountMinor: '650000' },
      ],
    });
    const savings = await request('POST', `/v1/spaces/${p.id}/accounts`, { kind: 'savings', name: 'Ahorros', openingBalanceMinor: '0' }, p.cookie, freshKey());
    expect((await p.rollover('2026-11')).accounts.find((a: Row) => a.id === savings.json().account.id)).toMatchObject({ group: 'money' });
    const november = await p.rollover('2026-11');
    expect(november.position).toEqual({ openingMinor: '4000000', closingMinor: '3350000' });
    expect(november.resultMinor).toBe('-650000');
    expect((await p.rollover('2026-10')).resultMinor).toBe('4000000');
    expect((await request('GET', `/v1/spaces/${p.id}/periods/rollover?month=2026-12`, undefined, p.cookie)).json().error.code).toBe('month_in_future');
    expect((await request('GET', `/v1/spaces/${p.id}/periods/rollover?month=2026-13`, undefined, p.cookie)).statusCode).toBe(400);
  });

  it('US-033: in a household, a private account stays out of what is carried — even for its owner', async () => {
    const cookie = await signedIn('ana@example.com');
    const casa: string = (await request('POST', '/v1/spaces', { kind: 'household', name: 'Casa' }, cookie)).json().space.id;
    const created = await request('POST', `/v1/spaces/${casa}/accounts`, { kind: 'cash', name: 'Mi cartera', openingBalanceMinor: '150000', openingDate: '2026-10-15' }, cookie, freshKey());
    expect(created.statusCode).toBe(201);
    const october = (await request('GET', `/v1/spaces/${casa}/periods/rollover?month=2026-10`, undefined, cookie)).json().rollover;
    expect(october.accounts.map((a: Row) => a.id)).not.toContain(created.json().account.id);
    expect(october.position.closingMinor).toBe('0');
  });
});
