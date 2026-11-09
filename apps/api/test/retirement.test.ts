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

function request(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown, cookie?: string) {
  return t.app.inject({ method, url, ...(payload === undefined ? {} : { payload: payload as object }), headers: cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {} });
}
async function signedIn(email: string): Promise<string> {
  await request('POST', '/v1/auth/register', { email, password: PASSWORD });
  const job = [...t.mail.jobs].reverse().find((j) => j.kind === 'verify-email' && j.to === email);
  if (job?.kind !== 'verify-email') throw new Error('no verification email');
  await request('POST', '/v1/auth/verify', { token: new URL(job.verifyUrl).searchParams.get('token') });
  return (await request('POST', '/v1/auth/session', { email, password: PASSWORD })).cookies.find((c) => c.name === SESSION_COOKIE)!.value;
}
async function ana() {
  const cookie = await signedIn('ana@example.com');
  const personal: string = (await request('GET', '/v1/spaces', undefined, cookie)).json().spaces[0].id;
  return { cookie, personal, base: `/v1/spaces/${personal}/retirement` };
}
const month = (period: string, amountMinor = '450000', extra: Record<string, unknown> = {}) => ({ period, employer: 'Colmado La Esquina', amountMinor, source: 'user_reported', ...extra });

// The test clock reads 2026-11-14: the last complete month is October 2026.
describe('US-115 contributions with their gaps — asked about, never concluded', () => {
  it('FR-261: each contribution and balance records its source — the person, or a statement and its date', async () => {
    const a = await ana();
    expect((await request('POST', `${a.base}/contributions`, month('2026-01'), a.cookie)).statusCode).toBe(201);
    expect((await request('POST', `${a.base}/contributions`, month('2026-02', '450000', { source: 'statement' }), a.cookie)).json().error.code).toBe('statement_date_required');
    const res = await request('POST', `${a.base}/contributions`, month('2026-02', '450000', { source: 'statement', statementOn: '2026-03-10' }), a.cookie);
    expect(res.json().contributions).toEqual([
      expect.objectContaining({ period: '2026-02', source: 'statement', statementOn: '2026-03-10' }),
      expect.objectContaining({ period: '2026-01', source: 'user_reported', statementOn: null }),
    ]);
    expect((await request('POST', `${a.base}/contributions`, month('2026-12'), a.cookie)).json().error.code).toBe('period_future');
    expect((await request('POST', `${a.base}/contributions`, month('2026-13'), a.cookie)).statusCode).toBe(400);
    expect((await request('POST', `${a.base}/balances`, { fund: 'AFP Popular', asOf: '2026-10-31', balanceMinor: '50000000', source: 'user_reported' }, a.cookie)).statusCode).toBe(204);
    expect((await request('GET', a.base, undefined, a.cookie)).json().balances).toEqual([expect.objectContaining({ fund: 'AFP Popular', source: 'user_reported', balanceMinor: '50000000' })]);
  });

  it('FR-262, AC-25.6: a run of months with nothing recorded is a question naming its months — answered by the person, never concluded', async () => {
    const a = await ana();
    for (const p of ['2026-01', '2026-02', '2026-06', '2026-07', '2026-10']) await request('POST', `${a.base}/contributions`, month(p), a.cookie);
    let gaps = (await request('GET', a.base, undefined, a.cookie)).json().gaps;
    expect(gaps).toEqual([
      { kind: 'question', from: '2026-03', to: '2026-05', months: 3, answers: [], answered: false },
      { kind: 'question', from: '2026-08', to: '2026-09', months: 2, answers: [], answered: false },
    ]);
    gaps = (await request('PUT', `${a.base}/gaps`, { from: '2026-03', to: '2026-05', answer: 'not_employed', note: 'Estuve estudiando.' }, a.cookie)).json().gaps;
    expect(gaps[0]).toMatchObject({ kind: 'question', answered: true, answers: [{ period: '2026-03', answer: 'not_employed' }, { period: '2026-04' }, { period: '2026-05' }] });
    expect((await request('PUT', `${a.base}/gaps`, { from: '2026-01', to: '2026-02', answer: 'other' }, a.cookie)).json().error.code).toBe('no_gap');
    // A contribution found later splits the question; the answers already given stay.
    await request('POST', `${a.base}/contributions`, month('2026-04'), a.cookie);
    gaps = (await request('GET', a.base, undefined, a.cookie)).json().gaps;
    expect(gaps.map((g: { from: string; to: string; answered: boolean }) => [g.from, g.to, g.answered])).toEqual([
      ['2026-03', '2026-03', true],
      ['2026-05', '2026-05', true],
      ['2026-08', '2026-09', false],
    ]);
  });

  it('FR-263, AC-25.5: a projection states every assumption in the same units as its figure — an estimate, never an entitlement', async () => {
    const a = await ana();
    const p = (await request('GET', `${a.base}/projection?annualReturnBp=1200&years=1&monthlyContributionMinor=10000`, undefined, a.cookie)).json().projection;
    expect(p).toEqual({
      assumptions: { startBalanceMinor: '0', balanceAsOf: null, monthlyContributionMinor: '10000', annualReturnBp: 1200, years: 1, currency: 'DOP' },
      estimatedBalanceMinor: expect.any(String),
      contributedMinor: '120000',
      label: 'estimated',
    });
    // From the latest balance and the last twelve months' average, compounded monthly in whole cents.
    await request('POST', `${a.base}/balances`, { fund: 'AFP Popular', asOf: '2026-10-31', balanceMinor: '50000000', source: 'statement', statementOn: '2026-11-05' }, a.cookie);
    await request('POST', `${a.base}/contributions`, month('2026-10', '15000000'), a.cookie);
    const q = (await request('GET', `${a.base}/projection?annualReturnBp=400&years=2`, undefined, a.cookie)).json().projection;
    expect(q.assumptions).toEqual({ startBalanceMinor: '50000000', balanceAsOf: '2026-10-31', monthlyContributionMinor: '1250000', annualReturnBp: 400, years: 2, currency: 'DOP' });
    expect(q.estimatedBalanceMinor).toBe('85335760');
    const exact = (await request('GET', `${a.base}/projection?annualReturnBp=1200&years=1&monthlyContributionMinor=10000`, undefined, a.cookie)).json().projection;
    expect(exact.assumptions.startBalanceMinor).toBe('50000000');
    // Nothing that reads as a pension or an entitlement.
    expect(JSON.stringify(q)).not.toMatch(/pension|entitle|derecho/i);
    expect((await request('GET', `${a.base}/projection?years=0`, undefined, a.cookie)).statusCode).toBe(400);
    expect((await request('GET', `${a.base}/projection?years=10&annualReturnBp=2500`, undefined, a.cookie)).statusCode).toBe(400);
  });

  it('exact compounding: 1% a month on RD$1,200.00 plus RD$100.00 a month for a year', async () => {
    const a = await ana();
    await request('POST', `${a.base}/balances`, { fund: 'AFP', asOf: '2026-10-31', balanceMinor: '120000', source: 'user_reported' }, a.cookie);
    expect((await request('GET', `${a.base}/projection?annualReturnBp=1200&years=1&monthlyContributionMinor=10000`, undefined, a.cookie)).json().projection.estimatedBalanceMinor).toBe('262043');
  });

  it('personal only, and only the person’s own', async () => {
    const a = await ana();
    const casa: string = (await request('POST', '/v1/spaces', { kind: 'household', name: 'Casa' }, a.cookie)).json().space.id;
    expect((await request('POST', `/v1/spaces/${casa}/retirement/contributions`, month('2026-01'), a.cookie)).json().error.code).toBe('personal_space_only');
    expect((await request('GET', a.base, undefined, await signedIn('luis@example.com'))).statusCode).toBe(403);
  });
});
