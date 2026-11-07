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
const freshKey = () => `year-test-${++keys}-0000`;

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

type Month = { month: string; state: string; incomeMinor: string | null; spendingMinor: string | null; earnedMinor: string | null };

async function personal(email = 'ana@example.com') {
  const p = await space('personal', email);
  const month = async (date: string, income: string, spending: string) => {
    await p.post('entries', { date, description: 'Salario', lines: [{ accountId: p.ids.cash, direction: 'debit', amountMinor: income }, { accountId: p.ids.salary, direction: 'credit', amountMinor: income }] });
    await p.post('entries', { date, description: 'Supermercado', lines: [{ accountId: p.ids.food, direction: 'debit', amountMinor: spending }, { accountId: p.ids.cash, direction: 'credit', amountMinor: spending }] });
  };
  const review = async (query = '') => (await request('GET', `/v1/spaces/${p.id}/periods/year${query}`, undefined, p.cookie)).json().review;
  return { ...p, month, review };
}

// The test clock reads 2026-11-14.
describe('US-057 the year so far', () => {
  it('AC-10.6: four months of history read as four months of coverage, with the months before the record named', async () => {
    const p = await personal();
    for (const m of ['07', '08', '09', '10']) await p.month(`2026-${m}-15`, '4000000', '2500000');
    await p.month('2026-11-05', '4000000', '1000000');
    const r = await p.review();
    expect(r).toMatchObject({
      period: { fiscalYearStart: '2026-01-01', asOf: '2026-11-14', fiscalYearStartMonth: 1 },
      available: true,
      unavailableReason: null,
      coverage: { completeMonths: 4, monthsInPeriod: 10, missing: [], beforeRecord: ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06'], recordStartsOn: '2026-07-15' },
      confidence: { level: 'partial', reasons: ['record_started_this_year'] },
      // Year to date includes November so far.
      totals: { incomeMinor: '20000000', spendingMinor: '11000000', earnedMinor: '9000000' },
      monthlyAverage: { incomeMinor: '4000000', spendingMinor: '2500000', earnedMinor: '1500000' },
    });
    expect(r.months.map((m: Month) => [m.month, m.state])).toEqual([
      ...['01', '02', '03', '04', '05', '06'].map((m) => [`2026-${m}`, 'before_record']),
      ['2026-07', 'recorded'],
      ['2026-08', 'recorded'],
      ['2026-09', 'recorded'],
      ['2026-10', 'recorded'],
      ['2026-11', 'in_progress'],
    ]);
  });

  it('AC-10.7: two missing months are named, carry no figure, and are not averaged in as zeros', async () => {
    const p = await personal();
    await p.month('2026-07-15', '4000000', '3000000');
    await p.month('2026-10-15', '6000000', '2000000');
    const r = await p.review();
    expect(r.coverage).toMatchObject({ completeMonths: 2, missing: ['2026-08', '2026-09'] });
    expect(r.confidence.reasons).toEqual(['missing_months', 'record_started_this_year']);
    expect(r.months.filter((m: Month) => m.state === 'missing')).toEqual([
      { month: '2026-08', state: 'missing', incomeMinor: null, spendingMinor: null, earnedMinor: null },
      { month: '2026-09', state: 'missing', incomeMinor: null, spendingMinor: null, earnedMinor: null },
    ]);
    // RD$100,000 over the two recorded months — RD$50,000 a month, not RD$25,000 over four.
    expect(r.monthlyAverage).toEqual({ incomeMinor: '5000000', spendingMinor: '2500000', earnedMinor: '2500000' });
  });

  it('FR-117: waits for the first complete month, and says so', async () => {
    const p = await personal();
    await p.month('2026-11-05', '4000000', '1000000');
    const r = await p.review();
    expect(r).toMatchObject({ available: false, unavailableReason: 'no_complete_month', monthlyAverage: null, coverage: { completeMonths: 0 } });
    expect(r.totals.earnedMinor).toBe('3000000');
    // As of an earlier day, the review is of that day.
    const july = await p.review('?asOf=2026-07-31');
    expect(july).toMatchObject({ period: { asOf: '2026-07-31' }, available: false });
    expect((await request('GET', `/v1/spaces/${p.id}/periods/year?asOf=2026-12-01`, undefined, p.cookie)).json().error.code).toBe('as_of_in_future');
  });

  it('FR-113: runs from the first day of the fiscal year, which the business sets', async () => {
    const b = await space('business');
    expect((await request('PUT', `/v1/spaces/${b.id}/periods/fiscal-year`, { startMonth: 13 }, b.cookie)).statusCode).toBe(400);
    expect((await request('PUT', `/v1/spaces/${b.id}/periods/fiscal-year`, { startMonth: 10 }, b.cookie)).json()).toEqual({ fiscalYearStartMonth: 10 });
    await b.post('sales', { kind: 'cash', moneyAccountId: b.ids.cash_register, soldOn: '2026-09-20', lines: [{ description: 'Arroz', quantity: '1', unitPriceMinor: '8000' }] });
    await b.post('sales', { kind: 'cash', moneyAccountId: b.ids.cash_register, soldOn: '2026-10-20', lines: [{ description: 'Arroz', quantity: '2', unitPriceMinor: '8000' }] });
    const r = (await request('GET', `/v1/spaces/${b.id}/periods/year`, undefined, b.cookie)).json().review;
    expect(r).toMatchObject({ period: { fiscalYearStart: '2026-10-01', fiscalYearStartMonth: 10 }, coverage: { completeMonths: 1, monthsInPeriod: 1, beforeRecord: [], missing: [] }, totals: { incomeMinor: '16000' } });
    expect(r.months.map((m: Month) => m.month)).toEqual(['2026-10', '2026-11']);
    // As of September, the fiscal year is the one that began last October.
    expect((await request('GET', `/v1/spaces/${b.id}/periods/year?asOf=2026-09-30`, undefined, b.cookie)).json().review.period.fiscalYearStart).toBe('2025-10-01');
  });

  it('AC-10.8: no score, rank or benchmark anywhere in what the API returns', async () => {
    const p = await personal();
    for (const m of ['08', '09', '10']) await p.month(`2026-${m}-15`, '4000000', '2500000');
    const body = (await request('GET', `/v1/spaces/${p.id}/periods/year`, undefined, p.cookie)).body.toLowerCase();
    for (const word of ['score', 'rank', 'benchmark', 'percentile', 'peer', 'grade']) expect(body).not.toContain(word);
  });
});

describe('US-058 compared with before', () => {
  it('AC-10.6: with four months of history the prior-year comparison is absent, with its reason; the prior month is there', async () => {
    const p = await personal();
    for (const m of ['07', '08', '09']) await p.month(`2026-${m}-15`, '4000000', '2500000');
    await p.month('2026-10-15', '4500000', '2000000');
    const { comparisons } = await p.review();
    expect(comparisons.lastYear).toEqual({ available: false, reason: 'no_prior_year', months: [], excluded: [], current: null, prior: null, change: null });
    expect(comparisons.priorPeriod).toMatchObject({
      available: true,
      months: [{ current: '2026-10', prior: '2026-09' }],
      current: { incomeMinor: '4500000', spendingMinor: '2000000', earnedMinor: '2500000' },
      prior: { incomeMinor: '4000000', spendingMinor: '2500000', earnedMinor: '1500000' },
      change: { incomeMinor: '500000', spendingMinor: '-500000', earnedMinor: '1000000' },
    });
  });

  it('FR-114: compares the same months last year, like for like, once last year is in the record', async () => {
    const p = await personal();
    await p.month('2025-09-15', '3500000', '3000000');
    await p.month('2025-10-15', '3500000', '2500000');
    // This year's record has a gap before September; those months are missing, not compared.
    await p.month('2026-09-15', '4000000', '2500000');
    await p.month('2026-10-15', '4000000', '2000000');
    const { comparisons, coverage } = await p.review();
    expect(coverage.missing).toEqual(['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08']);
    expect(comparisons.lastYear).toMatchObject({
      available: true,
      months: [
        { current: '2026-09', prior: '2025-09' },
        { current: '2026-10', prior: '2025-10' },
      ],
      excluded: [],
      current: { incomeMinor: '8000000', spendingMinor: '4500000', earnedMinor: '3500000' },
      prior: { incomeMinor: '7000000', spendingMinor: '5500000', earnedMinor: '1500000' },
      change: { incomeMinor: '1000000', spendingMinor: '-1000000', earnedMinor: '2000000' },
    });
  });

  it('FR-116: a month whose counterpart was not recorded is left out of both sides and named', async () => {
    const p = await personal();
    await p.month('2025-09-15', '3500000', '3000000');
    // October 2025 was never recorded; November 2025 was.
    await p.month('2025-11-15', '3500000', '3000000');
    await p.month('2026-09-15', '4000000', '2500000');
    await p.month('2026-10-15', '9000000', '1000000');
    const { lastYear, priorPeriod } = (await p.review()).comparisons;
    expect(lastYear).toMatchObject({
      available: true,
      months: [{ current: '2026-09', prior: '2025-09' }],
      excluded: [{ month: '2026-10', counterpart: '2025-10', reason: 'counterpart_missing' }],
      current: { incomeMinor: '4000000' },
      prior: { incomeMinor: '3500000' },
    });
    expect(priorPeriod).toMatchObject({ available: true, months: [{ current: '2026-10', prior: '2026-09' }] });
  });

  it('says why the prior month cannot be compared', async () => {
    const p = await personal();
    await p.month('2026-08-15', '4000000', '2500000');
    await p.month('2026-10-15', '4000000', '2500000');
    expect((await p.review()).comparisons.priorPeriod).toMatchObject({ available: false, reason: 'prior_month_missing' });
    const q = await personal('luis@example.com');
    await q.month('2026-10-15', '4000000', '2500000');
    expect((await q.review()).comparisons.priorPeriod).toMatchObject({ available: false, reason: 'prior_month_before_record' });
    const r = await personal('rosa@example.com');
    expect((await r.review()).comparisons).toMatchObject({ priorPeriod: { reason: 'no_complete_month' }, lastYear: { reason: 'no_complete_month' } });
  });
});

