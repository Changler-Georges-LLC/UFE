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
const freshKey = () => `write-off-test-${++keys}-0000`;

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
describe('US-045 a bad debt written off with a reason, the history kept', () => {
  async function invoiced() {
    const b = await business();
    const juan = await b.customer();
    const sale = (await b.sell({ kind: 'credit', customerId: juan.id, soldOn: '2026-06-01', dueOn: '2026-06-30' })).json().sale;
    const writeOff = (body: Record<string, unknown>, id = sale.id) => request('POST', `/v1/spaces/${b.space}/sales/${id}/write-off`, body, b.cookie);
    return { ...b, juan, sale, writeOff };
  }

  it('AC-08.7: written off, it is absent from every open list and present in the history with its reason', async () => {
    const b = await invoiced();
    const res = await b.writeOff({ reason: 'customer_unreachable', note: 'No contesta desde julio' });
    expect(res.statusCode).toBe(200);
    expect(res.json().sale).toMatchObject({
      state: 'written_off',
      outstandingMinor: '0',
      writeOff: { writtenOffOn: '2026-11-14', amountMinor: '1200000', reason: 'customer_unreachable', note: 'No contesta desde julio' },
    });
    // FR-090: the bad-debt expense carries it; the receivable is gone; revenue stays what was sold.
    expect(await b.balance('bad_debts')).toBe('1200000');
    expect(await b.balance('receivables')).toBe('0');
    expect(await b.balance('sales')).toBe('1200000');
    // Absent from the open lists.
    const ageing = (await request('GET', `/v1/spaces/${b.space}/receivables/ageing`, undefined, b.cookie)).json();
    expect(ageing.invoices).toEqual([]);
    const customer = (await request('GET', `/v1/spaces/${b.space}/customers/${b.juan.id}`, undefined, b.cookie)).json();
    expect(customer.customer.openMinor).toBe('0');
    const available = (await request('GET', `/v1/spaces/${b.space}/available-money?horizon=all`, undefined, b.cookie)).json();
    expect(available.components.find((c: { key: string }) => c.key === 'receivables').invoices).toEqual([]);
    // Present in the history, with its reason.
    expect(customer.sales).toEqual([expect.objectContaining({ reference: 'F-000001', state: 'written_off', writeOff: expect.objectContaining({ reason: 'customer_unreachable' }) })]);
    const june = (await request('GET', `/v1/spaces/${b.space}/sales?month=2026-06`, undefined, b.cookie)).json();
    expect(june.sales[0]).toMatchObject({ state: 'written_off', writeOff: { reason: 'customer_unreachable' } });
  });

  it('writes off only what is still owed after any payments', async () => {
    const b = await invoiced();
    await request('POST', `/v1/spaces/${b.space}/sales/${b.sale.id}/payments`, { moneyAccountId: b.ids.bank, paidOn: '2026-07-10', amountMinor: '400000' }, b.cookie, freshKey());
    const res = (await b.writeOff({ reason: 'customer_insolvent', writtenOffOn: '2026-10-01' })).json().sale;
    expect(res.writeOff).toMatchObject({ amountMinor: '800000', writtenOffOn: '2026-10-01' });
    expect(await b.balance('bad_debts')).toBe('800000');
    expect(await b.balance('receivables')).toBe('0');
    expect(await b.balance('bank')).toBe('400000');
  });

  it('ageing before the write-off still shows what was owed then', async () => {
    const b = await invoiced();
    await b.writeOff({ reason: 'disputed', writtenOffOn: '2026-10-01' });
    const september = (await request('GET', `/v1/spaces/${b.space}/receivables/ageing?asOf=2026-09-15`, undefined, b.cookie)).json();
    expect(september.invoices).toEqual([expect.objectContaining({ reference: 'F-000001', bucket: 'd61_90', outstandingMinor: '1200000' })]);
    expect((await request('GET', `/v1/spaces/${b.space}/receivables/ageing?asOf=2026-10-01`, undefined, b.cookie)).json().invoices).toEqual([]);
  });

  it('requires a reason — and a note when it is "other" — and only once, on an open invoice', async () => {
    const b = await invoiced();
    expect((await b.writeOff({})).statusCode).toBe(400);
    expect((await b.writeOff({ reason: 'bored' })).statusCode).toBe(400);
    expect((await b.writeOff({ reason: 'other' })).json().error.code).toBe('note_required');
    expect((await b.writeOff({ reason: 'too_small_to_pursue', writtenOffOn: '2026-05-01' })).json().error.code).toBe('before_sale');
    expect((await b.writeOff({ reason: 'too_small_to_pursue', writtenOffOn: '2026-11-20' })).json().error.code).toBe('date_in_future');
    expect((await b.writeOff({ reason: 'other', note: 'Cerró el negocio' })).statusCode).toBe(200);
    expect((await b.writeOff({ reason: 'disputed' })).json().error.code).toBe('invoice_closed');
    // Nothing more can be received on it, and it takes no promise.
    expect((await request('POST', `/v1/spaces/${b.space}/sales/${b.sale.id}/payments`, { moneyAccountId: b.ids.bank }, b.cookie, freshKey())).json().error.code).toBe('invoice_closed');
    const cash = (await b.sell({ kind: 'cash', moneyAccountId: b.ids.bank })).json().sale;
    expect((await b.writeOff({ reason: 'disputed' }, cash.id)).json().error.code).toBe('not_an_invoice');
  });
});
