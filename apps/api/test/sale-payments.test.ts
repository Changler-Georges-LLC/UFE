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
const freshKey = () => `payments-test-${++keys}-0000`;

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

async function business() {
  const cookie = await signedIn('dona@example.com');
  const space: string = (await request('POST', '/v1/spaces', { kind: 'business', name: 'Colmado Doña Rosa' }, cookie)).json().space.id;
  const list = async (): Promise<Acc[]> => (await request('GET', `/v1/spaces/${space}/accounts`, undefined, cookie)).json().accounts;
  const ids = Object.fromEntries((await list()).filter((a) => a.templateKey).map((a) => [a.templateKey, a.id])) as Record<string, string>;
  const balance = async (key: string) => (await list()).find((a) => a.id === ids[key])!.balanceMinor;
  const customer = async (body: Record<string, unknown> = {}) => {
    const res = await request('POST', `/v1/spaces/${space}/customers`, { name: 'Ferretería Juan', ...body }, cookie, freshKey());
    if (res.statusCode !== 201) throw new Error(res.body);
    return res.json().customer;
  };
  const sell = (body: Record<string, unknown>, key = freshKey()) =>
    request('POST', `/v1/spaces/${space}/sales`, { soldOn: '2026-11-10', lines: [{ description: 'Cemento', quantity: '10', unitPriceMinor: '120000' }], ...body }, cookie, key);
  return { cookie, space, ids, list, balance, customer, sell };
}

// The test clock reads 2026-11-14.
describe('US-042 a partial payment leaves the invoice open with the right remainder', () => {
  async function invoiced() {
    const b = await business();
    const juan = await b.customer();
    const sale = (await b.sell({ kind: 'credit', customerId: juan.id })).json().sale;
    const pay = (body: Record<string, unknown>, key = freshKey()) =>
      request('POST', `/v1/spaces/${b.space}/sales/${sale.id}/payments`, { moneyAccountId: b.ids.bank, paidOn: '2026-11-12', ...body }, b.cookie, key);
    return { ...b, juan, sale, pay };
  }

  it('AC-08.2: RD$5,000 against the RD$12,000 invoice — cash rises by RD$5,000, the invoice stays open at RD$7,000', async () => {
    const b = await invoiced();
    const res = await b.pay({ amountMinor: '500000' });
    expect(res.statusCode).toBe(201);
    expect(res.json().sale).toMatchObject({
      state: 'part_paid',
      totalMinor: '1200000',
      outstandingMinor: '700000',
      payments: [{ paidOn: '2026-11-12', amountMinor: '500000', discountMinor: '0', moneyAccountId: b.ids.bank, note: null, id: expect.any(String) }],
    });
    expect(await b.balance('bank')).toBe('500000');
    expect(await b.balance('receivables')).toBe('700000');
    expect(await b.balance('sales')).toBe('1200000');
    const customer = (await request('GET', `/v1/spaces/${b.space}/customers/${b.juan.id}`, undefined, b.cookie)).json().customer;
    expect(customer.openMinor).toBe('700000');
  });

  it('the rest, with no amount given, settles it: paid, nothing owed, the receivable cleared', async () => {
    const b = await invoiced();
    await b.pay({ amountMinor: '500000' });
    const rest = (await b.pay({ moneyAccountId: b.ids.cash_register })).json().sale;
    expect(rest).toMatchObject({ state: 'paid', outstandingMinor: '0' });
    expect(rest.payments.map((p: { amountMinor: string }) => p.amountMinor)).toEqual(['500000', '700000']);
    expect(await b.balance('receivables')).toBe('0');
    expect(await b.balance('cash_register')).toBe('700000');
    expect((await b.pay({ amountMinor: '1' })).json().error.code).toBe('invoice_closed');
  });

  it('FR-094: an early-settlement discount is its own line, never netted silently into the payment', async () => {
    const b = await invoiced();
    const res = (await b.pay({ amountMinor: '1176000', discountMinor: '24000' })).json().sale;
    expect(res).toMatchObject({ state: 'paid', outstandingMinor: '0', payments: [expect.objectContaining({ amountMinor: '1176000', discountMinor: '24000' })] });
    expect(await b.balance('bank')).toBe('1176000');
    expect(await b.balance('sales_discounts')).toBe('24000');
    expect(await b.balance('receivables')).toBe('0');
    expect(await b.balance('sales')).toBe('1200000');
    const entry = (await request('GET', `/v1/spaces/${b.space}/entries`, undefined, b.cookie)).json().entries[0];
    expect(entry.lines.map((l: { accountId: string; direction: string; amountMinor: string }) => [l.accountId, l.direction, l.amountMinor])).toEqual([
      [b.ids.bank, 'debit', '1176000'],
      [b.ids.sales_discounts, 'debit', '24000'],
      [b.ids.receivables, 'credit', '1200000'],
    ]);
  });

  it('never more than is owed, only on an invoice, and on a date that makes sense', async () => {
    const b = await invoiced();
    const over = await b.pay({ amountMinor: '1200001' });
    expect(over.json().error).toMatchObject({ code: 'exceeds_owed', details: { owedMinor: '1200000' } });
    expect((await b.pay({ amountMinor: '1200000', discountMinor: '1' })).json().error.code).toBe('exceeds_owed');
    expect((await b.pay({ paidOn: '2026-11-09' })).json().error.code).toBe('paid_before_sale');
    expect((await b.pay({ paidOn: '2026-11-15' })).json().error.code).toBe('date_in_future');
    expect((await b.pay({ moneyAccountId: b.ids.receivables })).json().error.code).toBe('account_not_money');
    const cash = (await b.sell({ kind: 'cash', moneyAccountId: b.ids.bank })).json().sale;
    expect((await request('POST', `/v1/spaces/${b.space}/sales/${cash.id}/payments`, { moneyAccountId: b.ids.bank }, b.cookie, freshKey())).json().error.code).toBe('not_an_invoice');
    expect(await b.balance('receivables')).toBe('1200000');
  });

  it('is recorded once per key', async () => {
    const b = await invoiced();
    const key = freshKey();
    await b.pay({ amountMinor: '500000' }, key);
    expect((await b.pay({ amountMinor: '500000' }, key)).json().sale.payments).toHaveLength(1);
    expect((await b.pay({ amountMinor: '400000' }, key)).json().error.code).toBe('idempotency_key_reused');
    expect(await b.balance('bank')).toBe('500000');
  });

  it('available money counts what is left on an invoice, not its full amount', async () => {
    const b = await invoiced();
    await b.pay({ amountMinor: '500000' });
    const month = (await request('GET', `/v1/spaces/${b.space}/available-money?horizon=all`, undefined, b.cookie)).json();
    const receivables = month.components.find((c: { key: string }) => c.key === 'receivables');
    expect(receivables.invoices).toEqual([expect.objectContaining({ reference: 'F-000001', outstandingMinor: '700000' })]);
  });
});
