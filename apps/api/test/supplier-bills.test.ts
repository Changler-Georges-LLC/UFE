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
const freshKey = () => `bills-test-${++keys}-0000`;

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
  const supplier = async (body: Record<string, unknown> = {}) => {
    const res = await request('POST', `/v1/spaces/${space}/suppliers`, { name: 'Distribuidora Corripio', paymentTermsDays: 30, ...body }, cookie, freshKey());
    if (res.statusCode !== 201) throw new Error(res.body);
    return res.json().supplier;
  };
  const bill = (body: Record<string, unknown>, key = freshKey()) =>
    request('POST', `/v1/spaces/${space}/bills`, { billedOn: '2026-11-05', lines: [{ description: 'Mercancía', amountMinor: '800000', expenseAccountId: ids.cost_of_sales }], ...body }, cookie, key);
  const pay = (id: string, body: Record<string, unknown>, key = freshKey()) =>
    request('POST', `/v1/spaces/${space}/bills/${id}/payments`, { moneyAccountId: ids.bank, paidOn: '2026-11-12', ...body }, cookie, key);
  // Money in the bank to pay from.
  await request(
    'POST',
    `/v1/spaces/${space}/entries`,
    { date: '2026-11-01', description: 'Capital', lines: [{ accountId: ids.bank, direction: 'debit', amountMinor: '5000000' }, { accountId: ids.owner_capital, direction: 'credit', amountMinor: '5000000' }] },
    cookie,
    freshKey(),
  );
  return { cookie, space, ids, balance, supplier, bill, pay };
}

// The test clock reads 2026-11-14.
describe('US-044 a supplier bill now, its payment later', () => {
  it('AC-08.4: a RD$8,000 bill — an expense and a payable exist, and cash is unchanged until it is paid', async () => {
    const b = await business();
    const corripio = await b.supplier({ taxId: '1-01-00123-2' });
    expect(corripio).toMatchObject({ taxId: '101001232', paymentTermsDays: 30, owedMinor: '0' });
    const res = await b.bill({ supplierId: corripio.id, reference: 'B0100000123' });
    expect(res.statusCode).toBe(201);
    expect(res.json().bill).toMatchObject({
      supplierName: 'Distribuidora Corripio',
      reference: 'B0100000123',
      billedOn: '2026-11-05',
      dueOn: '2026-12-05',
      totalMinor: '800000',
      outstandingMinor: '800000',
      state: 'open',
      payments: [],
    });
    expect(await b.balance('cost_of_sales')).toBe('800000');
    expect(await b.balance('payables')).toBe('800000');
    expect(await b.balance('bank')).toBe('5000000');
    // Paying it is a separate event: cash and the payable both fall, and the expense does not move.
    const paid = (await b.pay(res.json().bill.id, {})).json().bill;
    expect(paid).toMatchObject({ state: 'paid', outstandingMinor: '0' });
    expect(await b.balance('bank')).toBe('4200000');
    expect(await b.balance('payables')).toBe('0');
    expect(await b.balance('cost_of_sales')).toBe('800000');
  });

  it('pays in part, leaving the exact remainder, never more than owed', async () => {
    const b = await business();
    const corripio = await b.supplier();
    const id = (await b.bill({ supplierId: corripio.id })).json().bill.id;
    expect((await b.pay(id, { amountMinor: '300000' })).json().bill).toMatchObject({ state: 'part_paid', outstandingMinor: '500000' });
    expect((await b.pay(id, { amountMinor: '500001' })).json().error).toMatchObject({ code: 'exceeds_owed', details: { owedMinor: '500000' } });
    expect((await b.pay(id, { moneyAccountId: b.ids.cash_register })).json().bill).toMatchObject({ state: 'paid', outstandingMinor: '0' });
    expect((await b.pay(id, { amountMinor: '1' })).json().error.code).toBe('bill_closed');
    const detail = (await request('GET', `/v1/spaces/${b.space}/suppliers/${corripio.id}`, undefined, b.cookie)).json();
    expect(detail.supplier).toMatchObject({ owedMinor: '0', billCount: 1 });
    expect(detail.bills[0].payments.map((p: { amountMinor: string }) => p.amountMinor)).toEqual(['300000', '500000']);
  });

  it('a bill of several lines posts each expense; the month separates billed from paid', async () => {
    const b = await business();
    const corripio = await b.supplier();
    const res = await b.bill({
      supplierId: corripio.id,
      lines: [
        { description: 'Mercancía', amountMinor: '600000', expenseAccountId: b.ids.cost_of_sales },
        { description: 'Flete', amountMinor: '50000', expenseAccountId: b.ids.other_expense },
        { description: 'Más mercancía', amountMinor: '150000', expenseAccountId: b.ids.cost_of_sales },
      ],
    });
    expect(res.json().bill.totalMinor).toBe('800000');
    expect(await b.balance('cost_of_sales')).toBe('750000');
    expect(await b.balance('other_expense')).toBe('50000');
    await b.pay(res.json().bill.id, { amountMinor: '200000' });
    const m = (await request('GET', `/v1/spaces/${b.space}/bills?month=2026-11`, undefined, b.cookie)).json();
    expect(m).toMatchObject({ billedMinor: '800000', paidMinor: '200000' });
  });

  it('available money counts open bills as commitments — late ones too — and business figures are complete', async () => {
    const b = await business();
    const corripio = await b.supplier();
    await b.bill({ supplierId: corripio.id, dueOn: '2026-11-25' });
    await b.bill({ supplierId: corripio.id, billedOn: '2026-10-01', dueOn: '2026-10-31' }); // late
    await b.bill({ supplierId: corripio.id, dueOn: '2027-01-15' }); // after the month
    const month = (await request('GET', `/v1/spaces/${b.space}/available-money?horizon=month`, undefined, b.cookie)).json();
    const commitments = month.components.find((c: { key: string }) => c.key === 'commitments');
    expect(commitments.amountMinor).toBe('1600000');
    expect(commitments.bills.map((x: { dueOn: string }) => x.dueOn)).toEqual(['2026-10-31', '2026-11-25']);
    expect(month.totalMinor).toBe('3400000');
    expect(month.confidence).toEqual({ level: 'complete', reasons: [] });
  });

  it('refuses what is not a bill', async () => {
    const b = await business();
    const corripio = await b.supplier();
    const code = async (body: Record<string, unknown>) => (await b.bill(body)).json().error?.code;
    expect(await code({ supplierId: corripio.id, lines: [{ description: 'X', amountMinor: '100', expenseAccountId: b.ids.sales }] })).toBe('not_expense_account');
    expect(await code({ supplierId: corripio.id, dueOn: '2026-11-01' })).toBe('due_before_bill');
    expect(await code({ supplierId: corripio.id, billedOn: '2026-11-20' })).toBe('date_in_future');
    await b.bill({ supplierId: corripio.id, reference: 'B0100000123' });
    expect(await code({ supplierId: corripio.id, reference: 'B0100000123' })).toBe('reference_taken');
    // Another supplier may use the same number of their own.
    const other = await b.supplier({ name: 'Ferretería Ochoa' });
    expect((await b.bill({ supplierId: other.id, reference: 'B0100000123' })).statusCode).toBe(201);
    const id = (await b.bill({ supplierId: corripio.id })).json().bill.id;
    expect((await b.pay(id, { paidOn: '2026-11-01' })).json().error.code).toBe('paid_before_bill');
    expect((await b.pay(id, { moneyAccountId: b.ids.payables })).json().error.code).toBe('account_not_money');
    await request('PATCH', `/v1/spaces/${b.space}/suppliers/${corripio.id}`, { archived: true }, b.cookie);
    expect(await code({ supplierId: corripio.id })).toBe('supplier_archived');
  });

  it('is recorded once per key, and only in a business', async () => {
    const b = await business();
    const corripio = await b.supplier();
    const key = freshKey();
    const first = (await b.bill({ supplierId: corripio.id }, key)).json().bill;
    expect((await b.bill({ supplierId: corripio.id }, key)).json().bill.id).toBe(first.id);
    expect(await b.balance('payables')).toBe('800000');
    expect((await b.bill({ supplierId: corripio.id, note: 'otra' }, key)).json().error.code).toBe('idempotency_key_reused');
    const own = ((await request('GET', '/v1/spaces', undefined, b.cookie)).json().spaces as { id: string; kind: string }[]).find((s) => s.kind === 'personal')!.id;
    expect((await request('GET', `/v1/spaces/${own}/bills`, undefined, b.cookie)).json().error.code).toBe('business_only');
  });
});

// ---- Quick win: ITBIS on bill lines -------------------------------------------------------------

describe('ITBIS on a supplier bill', () => {
  it('is paid on top of the net, held as ITBIS adelantado — not a cost, and not in the stock value', async () => {
    const b = await business();
    const corripio = await b.supplier();
    const res = await b.bill({
      supplierId: corripio.id,
      lines: [
        { description: 'Mercancía', amountMinor: '800000', expenseAccountId: b.ids.cost_of_sales, itbis: 'general' },
        { description: 'Luz', amountMinor: '200000', expenseAccountId: b.ids.utilities, itbis: 'exempt' },
      ],
    });
    expect(res.statusCode).toBe(201);
    const bill = res.json().bill;
    expect(bill).toMatchObject({ itbisMinor: '144000', totalMinor: '1144000', outstandingMinor: '1144000' });
    expect(bill.lines[0]).toMatchObject({ itbisTreatment: 'general', itbisBp: 1800, itbisMinor: '144000' });
    expect(await b.balance('cost_of_sales')).toBe('800000');
    expect(await b.balance('itbis_receivable')).toBe('144000');
    expect(await b.balance('payables')).toBe('1144000');
    // Paying it in full clears the whole of it, tax included.
    expect((await b.pay(bill.id, {})).json().bill.state).toBe('paid');
  });
});

describe('an NCF on a supplier bill', () => {
  it('is checked the same way; a purchases comprobante is fine on a bill, a note is not', async () => {
    const b = await business();
    const corripio = await b.supplier();
    const bill = (reference: string) => b.bill({ supplierId: corripio.id, reference });
    expect((await bill('B1100000001')).json().bill).toMatchObject({ reference: 'B1100000001', ncf: { kind: 'purchases' } });
    expect((await bill('E310000000045')).json().bill.ncf).toMatchObject({ series: 'E', type: '31', kind: 'fiscal_credit' });
    expect((await bill('B0300000001')).json().error).toMatchObject({ code: 'ncf_wrong_type', details: { kind: 'debit_note' } });
    expect((await bill('E3100000045')).json().error).toMatchObject({ code: 'ncf_invalid', details: { problem: 'length' } });
  });
});
