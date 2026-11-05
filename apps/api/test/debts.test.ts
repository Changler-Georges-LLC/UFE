import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { debts, journalEntries, spends } from '../src/db/schema';
import { monthlyInterest } from '../src/obligations/debts.service';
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
const freshKey = () => `debt-test-${++keys}-0000`;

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

async function setup(email = 'jose@example.com') {
  const cookie = await signedIn(email);
  const space: string = (await request('GET', '/v1/auth/session', undefined, cookie)).json().activeSpaceId;
  const read = async () =>
    (await request('GET', `/v1/spaces/${space}/accounts`, undefined, cookie)).json().accounts as {
      id: string;
      templateKey: string | null;
      name: string | null;
      balanceMinor: string;
    }[];
  const ids = Object.fromEntries((await read()).filter((a) => a.templateKey).map((a) => [a.templateKey, a.id]));
  const balanceOf = async (id: string) => (await read()).find((a) => a.id === id)!.balanceMinor;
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
  const repay = (debtId: string, body: Record<string, unknown>, key = freshKey()) =>
    request('POST', `/v1/spaces/${space}/debts/${debtId}/repayments`, { paymentAccountId: ids.bank, paidOn: '2026-11-10', ...body }, cookie, key);
  const debt = async (id: string) => (await request('GET', `/v1/spaces/${space}/debts/${id}`, undefined, cookie)).json().debt;
  return { cookie, space, ids, read, balanceOf, borrow, repay, debt };
}

describe('the interest a month accrues', () => {
  it('is balance × rate ÷ 12, rounded half up to the cent', () => {
    expect(monthlyInterest(50000000n, 1800)).toBe(750000n);
    expect(monthlyInterest(100n, 1800)).toBe(2n); // 1.5 cents rounds up
    expect(monthlyInterest(0n, 1800)).toBe(0n);
    expect(monthlyInterest(50000000n, 0)).toBe(0n);
  });
});

// The test clock reads 2026-11-14.
describe('US-024 a debt with its rate, and principal and interest kept apart', () => {
  it('AC-05.2: of a RD$12,000 repayment with RD$4,000 principal, the debt falls RD$4,000 and interest expense rises RD$8,000', async () => {
    const s = await setup();
    const loan = await s.borrow();
    expect(await s.balanceOf(loan.liabilityAccountId)).toBe('50000000');
    const res = await s.repay(loan.id, { totalMinor: '1200000', principalMinor: '400000' });
    expect(res.statusCode).toBe(201);
    const repayment = res.json().repayment;
    expect(repayment).toMatchObject({ totalMinor: '1200000', principalMinor: '400000', interestMinor: '800000', feeMinor: '0' });
    expect(await s.balanceOf(loan.liabilityAccountId)).toBe('49600000');
    expect(await s.balanceOf(s.ids.interest_expense!)).toBe('800000');
    const entry = (await request('GET', `/v1/spaces/${s.space}/entries/${repayment.entryId}`, undefined, s.cookie)).json().entry;
    expect(entry.description).toBe('Pago de préstamo · Banco Popular');
    expect(entry.lines).toEqual([
      { lineNo: 1, accountId: loan.liabilityAccountId, direction: 'debit', amountMinor: '400000' },
      { lineNo: 2, accountId: s.ids.interest_expense, direction: 'debit', amountMinor: '800000' },
      { lineNo: 3, accountId: s.ids.bank, direction: 'credit', amountMinor: '1200000' },
    ]);
  });

  it('records the terms in its own liability account; received today, the money arrives in the bank', async () => {
    const s = await setup();
    const loan = await s.borrow({ feesMinor: '200000', termMonths: 36, note: 'Préstamo personal' });
    expect(loan).toMatchObject({
      lender: 'Banco Popular',
      principalMinor: '50000000',
      annualRateBps: 1800,
      feesMinor: '200000',
      termMonths: 36,
      startsOn: '2026-10-01',
      // Financed fees are owed on top of what arrived.
      outstandingMinor: '50200000',
      paid: { principalMinor: '0', interestMinor: '0', feeMinor: '0', count: 0 },
      obligationId: null,
    });
    const accounts = await s.read();
    expect(accounts.find((a) => a.id === loan.liabilityAccountId)).toMatchObject({ name: 'Préstamo · Banco Popular' });
    expect(await s.balanceOf(s.ids.bank!)).toBe('50000000');
    expect(await s.balanceOf(s.ids.interest_expense!)).toBe('200000');
  });

  it('a loan from before UFE opens with what is still owed, and the bank is untouched', async () => {
    const s = await setup();
    const car = await s.borrow({ lender: 'Asociación Cibao', receivedIntoAccountId: undefined, balanceMinor: '30000000', annualRateBps: 1450 });
    expect(car.outstandingMinor).toBe('30000000');
    expect(await s.balanceOf(s.ids.bank!)).toBe('0');
    // Equity is credit-normal: a debt you started with lowers your opening net worth.
    expect(await s.balanceOf(s.ids.opening_balance!)).toBe('-30000000');
  });

  it('with no split given, interest is the month’s at the stated rate and principal is the rest', async () => {
    const s = await setup();
    const loan = await s.borrow();
    const r = (await s.repay(loan.id, { totalMinor: '1200000' })).json().repayment;
    expect(r).toMatchObject({ interestMinor: '750000', principalMinor: '450000' });
    const withFee = (await s.repay(loan.id, { totalMinor: '1200000', feeMinor: '50000', interestMinor: '700000' })).json().repayment;
    expect(withFee).toMatchObject({ interestMinor: '700000', feeMinor: '50000', principalMinor: '450000' });
    const view = await s.debt(loan.id);
    expect(view.paid).toEqual({ principalMinor: '900000', interestMinor: '1450000', feeMinor: '50000', count: 2 });
    expect(view.outstandingMinor).toBe('49100000');
  });

  it('an interest-free debt is all principal; a payment smaller than the interest is all interest', async () => {
    const s = await setup();
    const family = await s.borrow({ lender: 'Tío Ramón', annualRateBps: 0, receivedIntoAccountId: undefined, principalMinor: '2000000' });
    expect((await s.repay(family.id, { totalMinor: '500000' })).json().repayment).toMatchObject({ principalMinor: '500000', interestMinor: '0' });
    const loan = await s.borrow();
    expect((await s.repay(loan.id, { totalMinor: '300000' })).json().repayment).toMatchObject({ principalMinor: '0', interestMinor: '300000' });
  });

  it('a split that does not add up, or more principal than is owed, is refused', async () => {
    const s = await setup();
    const loan = await s.borrow({ principalMinor: '1000000' });
    expect((await s.repay(loan.id, { totalMinor: '100000', principalMinor: '200000' })).json().error.code).toBe('split_mismatch');
    expect((await s.repay(loan.id, { totalMinor: '100000', principalMinor: '60000', interestMinor: '60000' })).json().error.code).toBe('split_mismatch');
    const over = await s.repay(loan.id, { totalMinor: '1100000', principalMinor: '1100000' });
    expect(over.json().error).toMatchObject({ code: 'repayment_exceeds_balance', details: { outstandingMinor: '1000000' } });
    expect((await s.repay(loan.id, { totalMinor: '100000', paymentAccountId: loan.liabilityAccountId })).json().error.code).toBe('account_not_money');
    expect((await s.repay(loan.id, { totalMinor: '100000', paymentAccountId: s.ids.food })).json().error.code).toBe('account_not_money');
  });

  it('a reversed repayment no longer counts, and what is owed comes back', async () => {
    const s = await setup();
    const loan = await s.borrow();
    const r = (await s.repay(loan.id, { totalMinor: '1200000', principalMinor: '400000' })).json().repayment;
    await request('POST', `/v1/spaces/${s.space}/entries/${r.entryId}/reversal`, { reason: 'wrong_amount' }, s.cookie, freshKey());
    const view = await s.debt(loan.id);
    expect(view.outstandingMinor).toBe('50000000');
    expect(view.paid.count).toBe(0);
    expect(view.repayments[0].reversalEntryId).toBeTruthy();
  });

  it('the same key replays a repayment; the key with another body is refused', async () => {
    const s = await setup();
    const loan = await s.borrow();
    const key = freshKey();
    const a = (await s.repay(loan.id, { totalMinor: '1200000' }, key)).json().repayment;
    expect((await s.repay(loan.id, { totalMinor: '1200000' }, key)).json().repayment).toEqual(a);
    expect((await s.repay(loan.id, { totalMinor: '1300000' }, key)).json().error.code).toBe('idempotency_key_reused');
    expect((await s.debt(loan.id)).paid.count).toBe(1);
  });
});

describe('a minimum payment becomes an instalment plan', () => {
  it('its dates are committed outflows, and the debt shows its next instalment and split', async () => {
    const s = await setup();
    const loan = await s.borrow({ minimumPaymentMinor: '1500000', paymentDay: 20, termMonths: 36 });
    expect(loan.obligationId).toBeTruthy();
    expect(loan.nextInstalment).toMatchObject({ dueOn: '2026-10-20', state: 'lapsed', kind: 'instalment_plan', amountMinor: '1500000' });
    expect(loan.nextSplit).toEqual({ interestMinor: '750000', principalMinor: '750000' });
    const commitments = (await request('GET', `/v1/spaces/${s.space}/available-money?horizon=month`, undefined, s.cookie))
      .json()
      .components.find((c: { key: string }) => c.key === 'commitments');
    expect(commitments.obligations.map((i: { dueOn: string }) => i.dueOn)).toEqual(['2026-10-20', '2026-11-20']);
  });

  it('paying an instalment from the commitments posts a split repayment, not a purchase', async () => {
    const s = await setup();
    const loan = await s.borrow({ minimumPaymentMinor: '1500000', paymentDay: 20 });
    const res = await request(
      'POST',
      `/v1/spaces/${s.space}/obligations/${loan.obligationId}/instances/2026-10-20/pay`,
      { paymentAccountId: s.ids.bank, paidOn: '2026-10-20' },
      s.cookie,
      freshKey(),
    );
    expect(res.statusCode).toBe(200);
    const instance = res.json().instance;
    expect(instance).toMatchObject({ state: 'paid', provenance: 'ledger', spendId: null });
    expect(instance.repaymentId).toBeTruthy();
    expect(await t.db.select().from(spends)).toHaveLength(0);
    const view = await s.debt(loan.id);
    expect(view.paid).toMatchObject({ principalMinor: '750000', interestMinor: '750000', count: 1 });
    expect(view.outstandingMinor).toBe('49250000');
    expect(view.nextInstalment.dueOn).toBe('2026-11-20');
    // The instalment's principal can be stated, as on the bank's statement.
    const stated = await request(
      'POST',
      `/v1/spaces/${s.space}/obligations/${loan.obligationId}/instances/2026-11-20/pay`,
      { paymentAccountId: s.ids.bank, principalMinor: '900000' },
      s.cookie,
      freshKey(),
    );
    expect(stated.statusCode).toBe(200);
    expect((await s.debt(loan.id)).paid).toMatchObject({ principalMinor: '1650000', interestMinor: '1350000', count: 2 });
  });
});

describe('what is refused', () => {
  it('a payment without its day, more owed than borrowed, a loan into a card, a balance with a disbursement', async () => {
    const s = await setup();
    const post = (body: Record<string, unknown>) =>
      request(
        'POST',
        `/v1/spaces/${s.space}/debts`,
        { lender: 'X', principalMinor: '100000', annualRateBps: 1000, startsOn: '2026-10-01', ...body },
        s.cookie,
        freshKey(),
      );
    expect((await post({ minimumPaymentMinor: '1000' })).json().error.code).toBe('payment_day_mismatch');
    expect((await post({ balanceMinor: '200000' })).json().error.code).toBe('balance_exceeds_principal');
    expect((await post({ receivedIntoAccountId: s.ids.credit_card })).json().error.code).toBe('account_not_money');
    expect((await post({ receivedIntoAccountId: s.ids.bank, balanceMinor: '50000' })).json().error.code).toBe('balance_with_disbursement');
    expect((await post({ annualRateBps: -1 })).statusCode).toBe(400);
    expect((await post({ annualRateBps: 18.5 })).statusCode).toBe(400);
    expect(await t.db.select().from(debts)).toHaveLength(0);
    expect(await t.db.select().from(journalEntries)).toHaveLength(0);
  });

  it('the interest category is required; outsiders see nothing', async () => {
    const s = await setup();
    const archived = await request('POST', `/v1/spaces/${s.space}/accounts/${s.ids.interest_expense}/archive`, undefined, s.cookie);
    expect(archived.json().error.code).toBe('category_required');
    const loan = await s.borrow();
    const outsider = await signedIn('pedro@example.com');
    expect((await request('GET', `/v1/spaces/${s.space}/debts`, undefined, outsider)).statusCode).toBe(403);
    expect((await request('POST', `/v1/spaces/${s.space}/debts/${loan.id}/repayments`, { paymentAccountId: s.ids.bank, totalMinor: '100' }, outsider, freshKey())).statusCode).toBe(403);
  });
});
