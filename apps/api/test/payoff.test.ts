import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { PlanDebt, simulate, STRATEGIES } from '../src/obligations/payoff';
import { createTestApp, TestApp } from './test-app';

const PASSWORD = 'clave-segura-2026';

const debt = (id: string, balance: number, rateBps: number, minimum: number): PlanDebt => ({
  id,
  lender: id,
  balanceMinor: BigInt(balance),
  annualRateBps: rateBps,
  minimumMinor: BigInt(minimum),
});

describe('FR-054 the payoff simulation', () => {
  it('an interest-free debt clears in balance ÷ payment months, whatever the strategy', () => {
    for (const st of STRATEGIES) {
      const r = simulate(st, [debt('a', 100000, 0, 10000)], 10000n, '2026-11');
      expect(r, st).toMatchObject({ paysOff: true, months: 10, endsOn: '2027-08', totalPaidMinor: '100000', totalInterestMinor: '0' });
    }
  });

  it('highest rate first never costs more interest than lowest balance first', () => {
    // Each minimum beats its interest (the card's is RD$2,000 a month), so even minimums alone clear it.
    const debts = [debt('card', 5000000, 4800, 250000), debt('car', 30000000, 1450, 900000), debt('family', 800000, 0, 50000)];
    const avalanche = simulate('highest_rate_first', debts, 2000000n, '2026-11');
    const snowball = simulate('lowest_balance_first', debts, 2000000n, '2026-11');
    const fixed = simulate('fixed_payment', debts, 2000000n, '2026-11');
    expect(avalanche.paysOff && snowball.paysOff && fixed.paysOff).toBe(true);
    expect(BigInt(avalanche.totalInterestMinor) <= BigInt(snowball.totalInterestMinor)).toBe(true);
    // Paying only the minimums takes longer and costs more than putting the whole budget to work.
    expect(fixed.months).toBeGreaterThan(avalanche.months);
    expect(BigInt(fixed.totalInterestMinor) > BigInt(avalanche.totalInterestMinor)).toBe(true);
    // The orderings differ: the card (48 %) goes first by rate, the family loan first by balance.
    expect(avalanche.payoffOrder[0]!.debtId).toBe('card');
    expect(snowball.payoffOrder[0]!.debtId).toBe('family');
    expect(fixed.monthlyMinor).toBe('1200000');
  });

  it('every peso is accounted for: paid is what was owed plus the interest, never a cent more', () => {
    let seed = 7;
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    for (let run = 0; run < 200; run++) {
      const debts = Array.from({ length: 1 + rand(4) }, (_, i) => {
        const balance = 10000 + rand(5000000);
        const rate = rand(6000);
        // A minimum that beats the interest by enough to clear it within five years.
        const minimum = Math.ceil((balance * rate) / 120000) + Math.ceil(balance / 60) + rand(50000);
        return debt(`d${i}`, balance, rate, minimum);
      });
      const minimums = debts.reduce((s, d) => s + d.minimumMinor, 0n);
      for (const st of STRATEGIES) {
        const r = simulate(st, debts, minimums + BigInt(rand(200000)), '2026-11');
        expect(r.paysOff, st).toBe(true);
        const owed = debts.reduce((s, d) => s + d.balanceMinor, 0n);
        expect(BigInt(r.totalPaidMinor), st).toBe(owed + BigInt(r.totalInterestMinor));
        expect(r.payoffOrder).toHaveLength(debts.length);
      }
    }
  });

  it('a payment that does not beat the interest never pays off — and says so', () => {
    const debts = [debt('loan', 100000000, 3600, 100000)];
    const fixed = simulate('fixed_payment', debts, 100000n, '2026-11');
    expect(fixed).toMatchObject({ paysOff: false, endsOn: null, neverPaid: [{ debtId: 'loan', reason: 'payment_below_interest' }] });
    // With a budget that does beat it, it clears.
    expect(simulate('highest_rate_first', debts, 5000000n, '2026-11').paysOff).toBe(true);
  });

  it('nothing owed is nothing to plan', () => {
    expect(simulate('highest_rate_first', [], 0n, '2026-11')).toMatchObject({ paysOff: true, months: 0, endsOn: null, totalPaidMinor: '0' });
  });
});

let t: TestApp;
let keys = 0;
const freshKey = () => `payoff-test-${++keys}-0000`;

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

describe('US-025 comparing payoff strategies', () => {
  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(async () => {
    await t.close();
  });

  async function setup() {
    const cookie = await signedIn('rafael@example.com');
    const space: string = (await request('GET', '/v1/auth/session', undefined, cookie)).json().activeSpaceId;
    const borrow = async (body: Record<string, unknown>) => {
      const res = await request(
        'POST',
        `/v1/spaces/${space}/debts`,
        { startsOn: '2026-10-01', ...body },
        cookie,
        freshKey(),
      );
      if (res.statusCode !== 201) throw new Error(res.body);
      return res.json().debt;
    };
    const plan = (q = '') => request('GET', `/v1/spaces/${space}/debts/plan${q}`, undefined, cookie);
    return { cookie, space, borrow, plan };
  }

  it('AC-05.3: each strategy shows a total cost and an end date, computed from stated assumptions', async () => {
    const s = await setup();
    await s.borrow({ lender: 'Tarjeta BHD', principalMinor: '5000000', annualRateBps: 4800, minimumPaymentMinor: '250000', paymentDay: 10 });
    await s.borrow({ lender: 'Asociación Cibao', principalMinor: '30000000', annualRateBps: 1450, minimumPaymentMinor: '900000', paymentDay: 20 });
    const res = await s.plan('?monthlyBudgetMinor=2000000');
    expect(res.statusCode).toBe(200);
    const plan = res.json();
    expect(plan).toMatchObject({ projection: true, startMonth: '2026-11', monthlyBudgetMinor: '2000000', minimumsMinor: '1150000' });
    expect(plan.assumptions).toEqual([
      'interest_monthly_at_stated_rate',
      'payments_every_month_from_start',
      'no_new_borrowing',
      'rates_do_not_change',
      'fees_not_included',
      'minimums_as_recorded',
    ]);
    expect(plan.strategies.map((r: { strategy: string }) => r.strategy)).toEqual(['highest_rate_first', 'lowest_balance_first', 'fixed_payment']);
    for (const r of plan.strategies) {
      expect(r.paysOff).toBe(true);
      expect(r.endsOn).toMatch(/^\d{4}-\d{2}$/);
      expect(BigInt(r.totalInterestMinor) > 0n).toBe(true);
    }
    expect(plan.cheapest).toBe('highest_rate_first');
  });

  it('defaults the budget to the payments, refuses less, and leaves paid-off debts out', async () => {
    const s = await setup();
    const card = await s.borrow({ lender: 'Tarjeta', principalMinor: '100000', annualRateBps: 3000, minimumPaymentMinor: '20000', paymentDay: 5 });
    await s.borrow({ lender: 'Banco', principalMinor: '1000000', annualRateBps: 1200, minimumPaymentMinor: '50000', paymentDay: 15 });
    expect((await s.plan()).json()).toMatchObject({ monthlyBudgetMinor: '70000', minimumsMinor: '70000' });
    const low = await s.plan('?monthlyBudgetMinor=60000');
    expect(low.statusCode).toBe(400);
    expect(low.json().error).toMatchObject({ code: 'budget_below_minimums', details: { minimumsMinor: '70000' } });
    const accounts = (await request('GET', `/v1/spaces/${s.space}/accounts`, undefined, s.cookie)).json().accounts as { id: string; templateKey: string }[];
    const bank = accounts.find((a) => a.templateKey === 'bank')!.id;
    await request('POST', `/v1/spaces/${s.space}/debts/${card.id}/repayments`, { paymentAccountId: bank, totalMinor: '100000', principalMinor: '100000' }, s.cookie, freshKey());
    expect((await s.plan()).json().debts.map((d: { lender: string }) => d.lender)).toEqual(['Banco']);
    expect((await s.plan('?monthlyBudgetMinor=diez')).statusCode).toBe(400);
  });

  it('with nothing owed, there is no cheapest plan; outsiders see nothing', async () => {
    const s = await setup();
    expect((await s.plan()).json()).toMatchObject({ debts: [], cheapest: null, monthlyBudgetMinor: '0' });
    const outsider = await signedIn('pedro@example.com');
    expect((await request('GET', `/v1/spaces/${s.space}/debts/plan`, undefined, outsider)).statusCode).toBe(403);
  });
});
