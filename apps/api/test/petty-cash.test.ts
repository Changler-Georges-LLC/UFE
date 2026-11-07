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
const freshKey = () => `petty-test-${++keys}-0000`;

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
  const balanceOf = async (id: string) => (await list()).find((a) => a.id === id)!.balanceMinor;
  const balance = (key: string) => balanceOf(ids[key]!);
  const post = (path: string, body: Record<string, unknown>, key = freshKey()) => request('POST', `/v1/spaces/${space}/${path}`, body, cookie, key);
  const fund = async (floatMinor = '500000') => {
    const res = await post('petty-cash', { name: 'Caja chica', floatMinor, fromAccountId: ids.bank, establishedOn: '2026-11-02' });
    if (res.statusCode !== 201) throw new Error(res.body);
    return res.json().fund;
  };
  const spend = (fundId: string, amountMinor: string, description = 'Fundas plásticas', expense = 'other_expense', key?: string) =>
    post(`petty-cash/${fundId}/disbursements`, { amountMinor, expenseAccountId: ids[expense], description, paidOn: '2026-11-10' }, key);
  const count = (accountId: string, countedMinor: string, reason?: string) => post('cash-counts', { accountId, countedMinor, ...(reason ? { reason } : {}) });
  const view = async (fundId: string) => (await request('GET', `/v1/spaces/${space}/petty-cash/${fundId}`, undefined, cookie)).json();
  return { cookie, space, ids, balance, balanceOf, post, fund, spend, count, view };
}

// The test clock reads 2026-11-14.
describe('US-049 petty cash', () => {
  it('AC-09.3: a RD$5,000 float with RD$1,200 spent, counted at RD$3,750 — a RD$50 variance, and nothing silently adjusted', async () => {
    const b = await business();
    const fund = await b.fund();
    expect(fund).toMatchObject({ name: 'Caja chica', floatMinor: '500000', balanceMinor: '500000', spentSinceTopUpMinor: '0', toRestoreMinor: '0', lastCount: null });
    expect(await b.balance('bank')).toBe('-500000');

    // FR-099: each small expense is an entry in the same books — Dr expense · Cr petty cash.
    expect((await b.spend(fund.id, '70000')).statusCode).toBe(201);
    expect((await b.spend(fund.id, '50000', 'Recibo de luz', 'utilities')).json().fund).toMatchObject({ balanceMinor: '380000', spentSinceTopUpMinor: '120000', toRestoreMinor: '120000' });
    expect(await b.balance('other_expense')).toBe('70000');
    expect(await b.balance('utilities')).toBe('50000');

    // The count names the difference and refuses to post it without a reason: the books are untouched.
    const silent = await b.count(fund.accountId, '375000');
    expect(silent.statusCode).toBe(400);
    expect(silent.json().error).toMatchObject({ code: 'reason_required', details: { expectedMinor: '380000', varianceMinor: '-5000' } });
    expect(await b.balanceOf(fund.accountId)).toBe('380000');
    expect(await b.balance('cash_over_short')).toBe('0');

    // With a reason, the RD$50 is its own entry, and the fund shows the count that found it.
    const counted = await b.count(fund.accountId, '375000', 'unrecorded_spending');
    expect(counted.json().count).toMatchObject({ expectedMinor: '380000', countedMinor: '375000', varianceMinor: '-5000', reason: 'unrecorded_spending' });
    expect(await b.balance('cash_over_short')).toBe('5000');
    expect((await b.view(fund.id)).fund).toMatchObject({
      balanceMinor: '375000',
      toRestoreMinor: '125000',
      lastCount: { expectedMinor: '380000', countedMinor: '375000', varianceMinor: '-5000', reason: 'unrecorded_spending' },
    });
  });

  it('a top-up restores the float by default, as a transfer, and starts the spending over', async () => {
    const b = await business();
    const fund = await b.fund();
    await b.spend(fund.id, '120000');
    const topped = await b.post(`petty-cash/${fund.id}/top-ups`, { fromAccountId: b.ids.cash_register, toppedUpOn: '2026-11-12' });
    expect(topped.statusCode).toBe(201);
    expect(topped.json().fund).toMatchObject({ balanceMinor: '500000', spentSinceTopUpMinor: '0', toRestoreMinor: '0' });
    expect(await b.balance('cash_register')).toBe('-120000');
    expect((await b.post(`petty-cash/${fund.id}/top-ups`, { fromAccountId: b.ids.bank })).json().error.code).toBe('petty_cash_full');
    // An explicit amount may go above the float, say for a busy week.
    expect((await b.post(`petty-cash/${fund.id}/top-ups`, { fromAccountId: b.ids.bank, amountMinor: '10000' })).json().fund.balanceMinor).toBe('510000');

    const { movements } = await b.view(fund.id);
    expect(movements.map((m: { kind: string; amountMinor: string }) => [m.kind, m.amountMinor])).toEqual([
      ['top_up', '10000'],
      ['top_up', '120000'],
      ['disbursement', '-120000'],
      ['float', '500000'],
    ]);
    const entries = (await request('GET', `/v1/spaces/${b.space}/entries`, undefined, b.cookie)).json().entries as { description: string; isTransfer?: boolean }[];
    expect(entries.map((e) => e.description)).toEqual(expect.arrayContaining(['Fondo de caja chica: Caja chica', 'Reposición de caja chica: Caja chica', 'Caja chica: Fundas plásticas']));
  });

  it('refuses to pay out more than the box holds, or for anything but an expense, and writes nothing', async () => {
    const b = await business();
    const fund = await b.fund('100000');
    const short = await b.spend(fund.id, '100001');
    expect(short.statusCode).toBe(409);
    expect(short.json().error).toMatchObject({ code: 'petty_cash_short', details: { balanceMinor: '100000' } });
    expect((await b.post(`petty-cash/${fund.id}/disbursements`, { amountMinor: '100', expenseAccountId: b.ids.inventory, description: 'x' })).json().error.code).toBe('account_not_expense');
    expect((await b.post(`petty-cash/${fund.id}/disbursements`, { amountMinor: '100', expenseAccountId: b.ids.cash_over_short, description: 'x' })).json().error.code).toBe('account_not_expense');
    expect((await b.post(`petty-cash/${fund.id}/disbursements`, { amountMinor: '100', expenseAccountId: b.ids.rent, description: ' ' })).statusCode).toBe(400);
    expect((await b.post(`petty-cash/${fund.id}/disbursements`, { amountMinor: '100', expenseAccountId: b.ids.rent, description: 'x', paidOn: '2026-11-15' })).json().error.code).toBe('date_in_future');
    expect((await b.post(`petty-cash/${fund.id}/top-ups`, { fromAccountId: fund.accountId, amountMinor: '100' })).json().error.code).toBe('transfer_same_account');
    expect((await b.post('petty-cash', { name: 'Otra', floatMinor: '100', fromAccountId: b.ids.rent })).json().error.code).toBe('account_not_money');
    expect((await b.view(fund.id)).fund.balanceMinor).toBe('100000');
  });

  it('records each operation once per idempotency key, and refuses the key for a different one', async () => {
    const b = await business();
    const key = freshKey();
    const body = { name: 'Caja chica', floatMinor: '500000', fromAccountId: b.ids.bank };
    const first = (await b.post('petty-cash', body, key)).json().fund;
    expect((await b.post('petty-cash', body, key)).json().fund.id).toBe(first.id);
    expect((await b.post('petty-cash', { ...body, floatMinor: '1' }, key)).json().error.code).toBe('idempotency_key_reused');

    const spendKey = freshKey();
    await b.spend(first.id, '1000', 'Café', 'other_expense', spendKey);
    expect((await b.spend(first.id, '1000', 'Café', 'other_expense', spendKey)).json().fund.balanceMinor).toBe('499000');
    expect((await b.spend(first.id, '2000', 'Café', 'other_expense', spendKey)).json().error.code).toBe('idempotency_key_reused');
    expect((await request('GET', `/v1/spaces/${b.space}/petty-cash`, undefined, b.cookie)).json().funds).toHaveLength(1);
  });

  it('belongs to a business', async () => {
    const cookie = await signedIn('ana@example.com');
    const casa: string = (await request('POST', '/v1/spaces', { kind: 'household', name: 'Casa' }, cookie)).json().space.id;
    expect((await request('GET', `/v1/spaces/${casa}/petty-cash`, undefined, cookie)).json().error.code).toBe('business_only');
  });
});
