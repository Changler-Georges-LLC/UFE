import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { bucketFor } from '../src/business/sales.service';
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
const freshKey = () => `ageing-test-${++keys}-0000`;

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
describe('US-043 ageing by due date, a promise shown apart', () => {
  const ageing = async (b: Awaited<ReturnType<typeof business>>, asOf?: string) =>
    (await request('GET', `/v1/spaces/${b.space}/receivables/ageing${asOf ? `?asOf=${asOf}` : ''}`, undefined, b.cookie)).json();
  const promise = (b: Awaited<ReturnType<typeof business>>, id: string, promisedOn: string | null) =>
    request('PUT', `/v1/spaces/${b.space}/sales/${id}/promise`, { promisedOn }, b.cookie);

  it('AC-08.3: due 15 March, promised for 30 March, aged on 20 March — in 1–30, the promise shown separately', async () => {
    const b = await business();
    const juan = await b.customer();
    const sale = (await b.sell({ kind: 'credit', customerId: juan.id, soldOn: '2026-02-28', dueOn: '2026-03-15' })).json().sale;
    const promised = (await promise(b, sale.id, '2026-03-30')).json().sale;
    expect(promised).toMatchObject({ promisedOn: '2026-03-30', promiseChanges: 1 });
    const a = await ageing(b, '2026-03-20');
    expect(a.asOf).toBe('2026-03-20');
    expect(a.invoices).toEqual([
      expect.objectContaining({ reference: 'F-000001', dueOn: '2026-03-15', daysPastDue: 5, bucket: 'd1_30', promisedOn: '2026-03-30', promiseBroken: false, outstandingMinor: '1200000' }),
    ]);
    expect(a.totals).toEqual({ current: '0', d1_30: '1200000', d31_60: '0', d61_90: '0', d90_plus: '0', all: '1200000' });
    // Once the promised day has gone by unpaid, it says so — and still sits where its due date puts it.
    expect((await ageing(b, '2026-04-05')).invoices[0]).toMatchObject({ bucket: 'd1_30', daysPastDue: 21, promiseBroken: true });
  });

  it('buckets from the due date: current, 1–30, 31–60, 61–90, 90+', () => {
    expect([-5, 0, 1, 30, 31, 60, 61, 90, 91, 400].map(bucketFor)).toEqual([
      'current',
      'current',
      'd1_30',
      'd1_30',
      'd31_60',
      'd31_60',
      'd61_90',
      'd61_90',
      'd90_plus',
      'd90_plus',
    ]);
  });

  it('is of a date: payments after it do not count, invoices after it are not there', async () => {
    const b = await business();
    const juan = await b.customer();
    const sale = (await b.sell({ kind: 'credit', customerId: juan.id, soldOn: '2026-09-01', dueOn: '2026-09-30' })).json().sale;
    await b.sell({ kind: 'credit', customerId: juan.id, soldOn: '2026-11-10', dueOn: '2026-12-10' });
    await request('POST', `/v1/spaces/${b.space}/sales/${sale.id}/payments`, { moneyAccountId: b.ids.bank, paidOn: '2026-11-01', amountMinor: '500000' }, b.cookie, freshKey());
    const october = await ageing(b, '2026-10-15');
    expect(october.invoices.map((i: { reference: string; outstandingMinor: string; bucket: string }) => [i.reference, i.outstandingMinor, i.bucket])).toEqual([['F-000001', '1200000', 'd1_30']]);
    const today = await ageing(b);
    expect(today.invoices.map((i: { reference: string; outstandingMinor: string; bucket: string }) => [i.reference, i.outstandingMinor, i.bucket])).toEqual([
      ['F-000001', '700000', 'd31_60'],
      ['F-000002', '1200000', 'current'],
    ]);
    // Paid in full, it leaves today's ageing — but is still in October's.
    await request('POST', `/v1/spaces/${b.space}/sales/${sale.id}/payments`, { moneyAccountId: b.ids.bank, paidOn: '2026-11-12' }, b.cookie, freshKey());
    expect((await ageing(b)).invoices.map((i: { reference: string }) => i.reference)).toEqual(['F-000002']);
    expect((await ageing(b, '2026-10-15')).invoices.map((i: { reference: string }) => i.reference)).toEqual(['F-000001']);
    expect((await request('GET', `/v1/spaces/${b.space}/receivables/ageing?asOf=2026-11-20`, undefined, b.cookie)).json().error.code).toBe('as_of_in_future');
  });

  it('totals per customer, the latest payers first', async () => {
    const b = await business();
    const juan = await b.customer();
    const maria = await b.customer({ name: 'Colmado María' });
    await b.sell({ kind: 'credit', customerId: juan.id, soldOn: '2026-10-01', dueOn: '2026-10-20' });
    await b.sell({ kind: 'credit', customerId: maria.id, soldOn: '2026-07-01', dueOn: '2026-07-15', lines: [{ description: 'Arroz', quantity: '1', unitPriceMinor: '300000' }] });
    await b.sell({ kind: 'credit', customerId: maria.id, soldOn: '2026-11-10', dueOn: '2026-12-01', lines: [{ description: 'Aceite', quantity: '1', unitPriceMinor: '100000' }] });
    const a = await ageing(b);
    expect(a.customers.map((c: { customerName: string; totals: Record<string, string> }) => [c.customerName, c.totals.d90_plus, c.totals.current, c.totals.all])).toEqual([
      ['Colmado María', '300000', '100000', '400000'],
      ['Ferretería Juan', '0', '0', '1200000'],
    ]);
    expect(a.totals.all).toBe('1600000');
  });

  it('a promise is only for an open invoice, after its date; moving it is counted and clearing it is allowed', async () => {
    const b = await business();
    const juan = await b.customer();
    const sale = (await b.sell({ kind: 'credit', customerId: juan.id })).json().sale;
    expect((await promise(b, sale.id, '2026-11-01')).json().error.code).toBe('promise_before_sale');
    await promise(b, sale.id, '2026-11-20');
    expect((await promise(b, sale.id, '2026-11-28')).json().sale).toMatchObject({ promisedOn: '2026-11-28', promiseChanges: 2 });
    expect((await promise(b, sale.id, '2026-11-28')).json().sale.promiseChanges).toBe(2);
    expect((await promise(b, sale.id, null)).json().sale).toMatchObject({ promisedOn: null, promiseChanges: 2 });
    const cash = (await b.sell({ kind: 'cash', moneyAccountId: b.ids.bank })).json().sale;
    expect((await promise(b, cash.id, '2026-11-20')).json().error.code).toBe('not_an_invoice');
    await request('POST', `/v1/spaces/${b.space}/sales/${sale.id}/payments`, { moneyAccountId: b.ids.bank, paidOn: '2026-11-12' }, b.cookie, freshKey());
    expect((await promise(b, sale.id, '2026-11-20')).json().error.code).toBe('invoice_closed');
  });
});
