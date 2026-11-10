import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { threeMonthsBefore } from '../src/position/position.service';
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
const freshKey = () => `position-test-${++keys}-0000`;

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




type Section = { status: string; missing: string | null } & Record<string, unknown>;
type Position = { asOf: string; since: string; currency: string; liquidity: Section; netWorth: Section; protection: Section; resilience: Section; longTerm: Section };

async function person(email = 'persona@example.com') {
  const cookie = await signedIn(email);
  const space: string = (await request('GET', '/v1/auth/session', undefined, cookie)).json().activeSpaceId;
  const ids = Object.fromEntries(((await request('GET', `/v1/spaces/${space}/accounts`, undefined, cookie)).json().accounts as { id: string; templateKey: string | null }[]).filter((a) => a.templateKey).map((a) => [a.templateKey, a.id])) as Record<string, string>;
  const entry = async (date: string, debit: string, credit: string, amountMinor: string) => {
    const res = await request('POST', `/v1/spaces/${space}/entries`, { date, description: 'Movimiento', lines: [{ accountId: debit, direction: 'debit', amountMinor }, { accountId: credit, direction: 'credit', amountMinor }] }, cookie, freshKey());
    if (res.statusCode !== 201) throw new Error(res.body);
  };
  const bill = async (body: Record<string, unknown> = {}) => {
    const res = await request('POST', `/v1/spaces/${space}/obligations`, { kind: 'recurring_bill', payee: 'Alquiler', amountMinor: '2500000', cadence: 'monthly', dayOfMonth: 5, startsOn: '2026-10-01', categoryAccountId: ids.utilities, ...body }, cookie, freshKey());
    if (res.statusCode !== 201) throw new Error(res.body);
  };
  const view = async (q = ''): Promise<Position> => {
    const res = await request('GET', `/v1/spaces/${space}/position${q}`, undefined, cookie);
    if (res.statusCode !== 200) throw new Error(res.body);
    return res.json();
  };
  return { cookie, space, ids, entry, bill, view };
}

/** Every key and string value in a response, however deep. */
function words(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) value.forEach((v) => words(v, out));
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) (out.push(k), words(v, out));
  else if (typeof value === 'string') out.push(value);
  return out;
}

// The test clock reads 2026-11-14.
describe('US-129 the complete position', () => {
  it('FR-302: five sections, each broken into what it is made of, beside the person’s own earlier position', async () => {
    const p = await person();
    await p.entry('2026-01-05', p.ids.bank!, p.ids.opening_balance!, '10000000');
    await p.entry('2026-10-01', p.ids.bank!, p.ids.other_income!, '5000000');
    const v = await p.view();
    expect(Object.keys(v)).toEqual(['asOf', 'since', 'currency', 'liquidity', 'netWorth', 'protection', 'resilience', 'longTerm']);
    expect(v).toMatchObject({ asOf: '2026-11-14', since: '2026-08-14', currency: 'DOP' });
    expect(v.liquidity).toMatchObject({ status: 'shown', totalMinor: '15000000', cardsOwedMinor: '0', then: { asOf: '2026-08-14', totalMinor: '10000000' } });
    expect(v.liquidity.accounts).toContainEqual(expect.objectContaining({ id: p.ids.bank, balanceMinor: '15000000' }));
    expect(v.netWorth).toMatchObject({ status: 'shown', netMinor: '15000000', parts: { moneyMinor: '15000000', otherAccountsMinor: '0', registerMinor: '0' }, then: { netMinor: '10000000' } });
    expect((await p.view('?since=2026-02-01')).netWorth).toMatchObject({ then: { asOf: '2026-02-01', netMinor: '10000000' } });
  });

  it('FR-305: resilience is months of committed outflows that liquid reserves cover — the computation shown', async () => {
    const p = await person();
    await p.entry('2026-01-05', p.ids.bank!, p.ids.opening_balance!, '10000000');
    await p.bill();
    // A yearly RD$12,000 counts as RD$1,000 a month.
    await p.bill({ kind: 'subscription', payee: 'Dominio', amountMinor: '1200000', cadence: 'yearly', dayOfMonth: undefined, startsOn: '2026-03-02' });
    const r = (await p.view()).resilience;
    expect(r.monthlyCommittedMinor).toBe('2600000');
    expect(r.months).toBe('3.8');
    const monthly = BigInt(r.monthlyCommittedMinor as string);
    expect(r).toMatchObject({ status: 'shown', missing: null, reservesMinor: '10000000' });
    expect((r.commitments as { monthlyMinor: string }[]).reduce((s, l) => s + BigInt(l.monthlyMinor), 0n)).toBe(monthly);
    const tenths = (10000000n * 10n) / monthly;
    expect(r.months).toBe(`${tenths / 10n}.${tenths % 10n}`);
    // In August only the yearly one had begun.
    expect(r.then).toMatchObject({ asOf: '2026-08-14', reservesMinor: '10000000', monthlyCommittedMinor: '100000', months: '100.0' });
    // Before anything was committed there are no months to state, rather than an infinite number.
    expect((await p.view('?since=2026-02-01')).resilience.then).toMatchObject({ monthlyCommittedMinor: '0', months: null });
  });

  it('FR-304: a section with nothing behind it is returned as missing, with why — never left out', async () => {
    const p = await person();
    let v = await p.view();
    expect(v.liquidity).toMatchObject({ status: 'missing', missing: 'nothing_recorded', accounts: [] });
    expect(v.netWorth).toMatchObject({ status: 'missing', missing: 'nothing_recorded' });
    expect(v.resilience).toMatchObject({ status: 'missing', missing: 'no_money_recorded', months: null });
    await p.entry('2026-01-05', p.ids.bank!, p.ids.opening_balance!, '10000000');
    v = await p.view();
    expect(v.liquidity.status).toBe('shown');
    expect(v.netWorth.status).toBe('shown');
    expect(v.protection).toMatchObject({ status: 'missing', missing: 'none_recorded', inForce: [], lapsed: [] });
    expect(v.resilience).toMatchObject({ status: 'missing', missing: 'no_commitments', months: null });
    expect(v.longTerm).toMatchObject({ status: 'missing', missing: 'none_recorded', retirement: [], goals: [], retirementKeptHere: true });
  });

  it('AC-30.4: an asset with no value is shown as a gap in net worth, not omitted', async () => {
    const p = await person();
    await p.entry('2026-01-05', p.ids.bank!, p.ids.opening_balance!, '10000000');
    const car = (await request('POST', `/v1/spaces/${p.space}/assets`, { description: 'Toyota Corolla 2018', category: 'vehicle', acquiredOn: '2023-03-15', costMinor: '95000000' }, p.cookie, freshKey())).json().asset;
    const nw = (await p.view()).netWorth;
    expect(nw).toMatchObject({ status: 'partial', netMinor: '10000000', unvalued: [{ id: car.id, description: 'Toyota Corolla 2018' }] });
  });

  it('protection and long-term: cover in force and cover that ran out; retirement and open goals as recorded', async () => {
    const p = await person();
    const policy = { insurer: 'Seguros Reservas', policyNumber: 'AUT-1', kind: 'vehicle', insured: 'Toyota Corolla 2019', coverage: null, sumInsuredMinor: '95000000', premiumMinor: '3200000', premiumCadence: 'annual' };
    expect((await request('POST', `/v1/spaces/${p.space}/insurance`, { ...policy, startsOn: '2026-06-01', endsOn: '2027-06-01' }, p.cookie)).statusCode).toBe(201);
    expect((await request('POST', `/v1/spaces/${p.space}/insurance`, { ...policy, kind: 'health', insured: 'Familia', sumInsuredMinor: null, startsOn: '2025-09-01', endsOn: '2026-09-01' }, p.cookie)).statusCode).toBe(201);
    await request('POST', `/v1/spaces/${p.space}/retirement/balances`, { fund: 'AFP Popular', asOf: '2026-06-30', balanceMinor: '40000000', source: 'user_reported' }, p.cookie);
    await request('POST', `/v1/spaces/${p.space}/retirement/balances`, { fund: 'AFP Popular', asOf: '2026-10-31', balanceMinor: '50000000', source: 'user_reported' }, p.cookie);
    expect((await request('POST', `/v1/spaces/${p.space}/goals`, { name: 'Inicial de la casa', targetMinor: '200000000', targetDate: '2029-12-31', linkedAccountId: p.ids.savings }, p.cookie, freshKey())).statusCode).toBe(201);
    const v = await p.view();
    expect(v.protection).toMatchObject({ status: 'partial', kindsCovered: ['vehicle'], inForce: [expect.objectContaining({ kind: 'vehicle', sumInsuredMinor: '95000000', endsOn: '2027-06-01' })], lapsed: [expect.objectContaining({ kind: 'health' })] });
    expect(v.longTerm).toMatchObject({
      status: 'shown',
      retirement: [expect.objectContaining({ fund: 'AFP Popular', asOf: '2026-10-31', balanceMinor: '50000000' })],
      retirementTotals: [{ currency: 'DOP', balanceMinor: '50000000' }],
      goals: [expect.objectContaining({ name: 'Inicial de la casa', targetMinor: '200000000', savedMinor: '0' })],
    });
  });

  it('AC-30.3 / FR-303: no score, rank or benchmark anywhere in the response; only the person’s own records', async () => {
    const p = await person();
    await p.entry('2026-01-05', p.ids.bank!, p.ids.opening_balance!, '10000000');
    await p.bill();
    const other = await person('otra.persona@example.com');
    await other.entry('2026-01-05', other.ids.bank!, other.ids.opening_balance!, '99900000');
    const res = await request('GET', `/v1/spaces/${p.space}/position`, undefined, p.cookie);
    for (const w of words(res.json())) expect(w).not.toMatch(/score|rank|benchmark|percentile|grade|rating|peer|average|median|compare/i);
    expect(res.body).not.toContain('99900000');
    // Someone else's space is not theirs to read.
    expect((await request('GET', `/v1/spaces/${other.space}/position`, undefined, p.cookie)).statusCode).toBe(403);
  });

  it('refuses a comparison date that is not a past day', async () => {
    const p = await person();
    expect((await request('GET', `/v1/spaces/${p.space}/position?since=2026-11-14`, undefined, p.cookie)).json().error.code).toBe('since_not_before_today');
    expect((await request('GET', `/v1/spaces/${p.space}/position?since=ayer`, undefined, p.cookie)).json().error.code).toBe('period_invalid');
  });

  it('three months before, kept to the end of a shorter month', async () => {
    expect(threeMonthsBefore('2026-05-31')).toBe('2026-02-28');
    expect(threeMonthsBefore('2026-01-15')).toBe('2025-10-15');
  });
});
