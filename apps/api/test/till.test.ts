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
const freshKey = () => `till-test-${++keys}-0000`;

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

async function business(email = 'dona@example.com') {
  const cookie = await signedIn(email);
  const space: string = (await request('POST', '/v1/spaces', { kind: 'business', name: 'Colmado Doña Rosa' }, cookie)).json().space.id;
  const list = async (): Promise<Acc[]> => (await request('GET', `/v1/spaces/${space}/accounts`, undefined, cookie)).json().accounts;
  const ids = Object.fromEntries((await list()).filter((a) => a.templateKey).map((a) => [a.templateKey, a.id])) as Record<string, string>;
  const balance = async (key: string) => (await list()).find((a) => a.id === ids[key])!.balanceMinor;
  const post = (path: string, body: Record<string, unknown>) => request('POST', `/v1/spaces/${space}/${path}`, body, cookie, freshKey());
  const till = async (date?: string) => (await request('GET', `/v1/spaces/${space}/till${date ? `?date=${date}` : ''}`, undefined, cookie)).json().till;
  const sell = (amount: string, soldOn = '2026-11-14') =>
    post('sales', { kind: 'cash', moneyAccountId: ids.cash_register, soldOn, lines: [{ description: 'Venta', quantity: '1', unitPriceMinor: amount }] });
  return { cookie, space, ids, balance, post, till, sell };
}

// The test clock reads 2026-11-14.
describe('US-051 till count', () => {
  it('counts the till by bill and coin, and a RD$50 shortfall shows the same day, posted only with its reason', async () => {
    const b = await business();
    // Yesterday the till ended with RD$1,000; today it sold RD$1,500 and paid RD$200 for ice.
    await b.sell('100000', '2026-11-13');
    await b.sell('150000');
    await b.post('entries', {
      date: '2026-11-14',
      description: 'Hielo',
      lines: [
        { accountId: b.ids.other_expense, direction: 'debit', amountMinor: '20000' },
        { accountId: b.ids.cash_register, direction: 'credit', amountMinor: '20000' },
      ],
    });
    expect(await b.till()).toMatchObject({
      date: '2026-11-14',
      openingMinor: '100000',
      cashSalesMinor: '150000',
      otherInMinor: '0',
      outMinor: '-20000',
      differencesMinor: '0',
      expectedMinor: '230000',
      status: 'not_counted',
      counts: [],
    });

    // 1×2000 + 2×100 + 1×25 + 2×10 + 1×5 = RD$2,250 — RD$50 short of the books' RD$2,300.
    const denominations = { '200000': 1, '10000': 2, '5000': 0, '2500': 1, '1000': 2, '500': 1 };
    const silent = await b.post('cash-counts', { accountId: b.ids.cash_register, countedMinor: '225000', denominations });
    expect(silent.json().error).toMatchObject({ code: 'reason_required', details: { expectedMinor: '230000', varianceMinor: '-5000' } });
    expect((await b.till()).status).toBe('not_counted');

    const counted = await b.post('cash-counts', { accountId: b.ids.cash_register, countedMinor: '225000', denominations, reason: 'change_error' });
    expect(counted.statusCode).toBe(201);
    // Zero counts are not kept: only the bills and coins actually found.
    expect(counted.json().count.denominations).toEqual({ '200000': 1, '10000': 2, '2500': 1, '1000': 2, '500': 1 });
    const day = await b.till();
    expect(day).toMatchObject({ status: 'short', differencesMinor: '-5000', expectedMinor: '225000' });
    expect(day.counts).toEqual([expect.objectContaining({ expectedMinor: '230000', countedMinor: '225000', varianceMinor: '-5000', reason: 'change_error' })]);
    expect(await b.balance('cash_over_short')).toBe('5000');

    // Counted again after the shortfall is posted, the till agrees.
    await b.post('cash-counts', { accountId: b.ids.cash_register, countedMinor: '225000' });
    expect((await b.till()).status).toBe('balanced');
    expect((await b.till()).recent).toHaveLength(2);
    // Yesterday's day stands on its own.
    expect(await b.till('2026-11-13')).toMatchObject({ openingMinor: '0', cashSalesMinor: '100000', expectedMinor: '100000', status: 'not_counted' });
  });

  it('refuses bills and coins that do not add up, or are not the currency’s, and writes nothing', async () => {
    const b = await business();
    await b.sell('50000');
    const mismatch = await b.post('cash-counts', { accountId: b.ids.cash_register, countedMinor: '50000', denominations: { '20000': 2 } });
    expect(mismatch.json().error).toMatchObject({ code: 'denominations_mismatch', details: { totalMinor: '40000' } });
    expect((await b.post('cash-counts', { accountId: b.ids.cash_register, countedMinor: '50000', denominations: { '30000': 1, '20000': 1 } })).json().error.code).toBe('denominations_unknown');
    expect((await b.post('cash-counts', { accountId: b.ids.cash_register, countedMinor: '50000', denominations: { '20000': -1 } })).statusCode).toBe(400);
    expect((await b.till()).counts).toEqual([]);
    expect((await b.post('cash-counts', { accountId: b.ids.cash_register, countedMinor: '50000', denominations: { '50000': 1 } })).statusCode).toBe(201);
    expect((await b.till()).status).toBe('balanced');
  });

  it('is a business till, of a cash account, for today or before', async () => {
    const b = await business();
    expect((await request('GET', `/v1/spaces/${b.space}/till?accountId=${b.ids.bank}`, undefined, b.cookie)).json().error.code).toBe('account_not_cash');
    expect((await request('GET', `/v1/spaces/${b.space}/till?date=2026-11-15`, undefined, b.cookie)).json().error.code).toBe('date_in_future');
    const cookie = await signedIn('ana@example.com');
    const casa: string = (await request('POST', '/v1/spaces', { kind: 'household', name: 'Casa' }, cookie)).json().space.id;
    expect((await request('GET', `/v1/spaces/${casa}/till`, undefined, cookie)).json().error.code).toBe('business_only');
  });
});
