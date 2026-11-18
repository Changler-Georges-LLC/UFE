import { sql } from 'drizzle-orm';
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
const freshKey = () => `sales-test-${++keys}-0000`;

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
  // E16: charging ITBIS needs a confirmed tax profile in force on the sale date.
  const registered = async (itbis: 'yes' | 'no' = 'yes', effectiveFrom = '2026-01-01') => {
    const d = (await request('POST', `/v1/spaces/${space}/tax-determinations`, { legal_form: 'company', regime: 'ordinary', itbis }, cookie, freshKey())).json().determination;
    const res = await request('POST', `/v1/spaces/${space}/tax-profile`, { determinationId: d.id, taxId: '131234569', effectiveFrom }, cookie);
    if (res.statusCode !== 200) throw new Error(res.body);
    return res.json().profile as { id: string };
  };
  return { cookie, space, ids, list, balance, customer, sell, registered };
}

// The test clock reads 2026-11-14.
describe('US-041 a cash sale and a credit sale, recorded differently', () => {
  it('AC-08.1: a RD$12,000 credit sale — revenue rises by RD$12,000, a receivable of RD$12,000, cash unchanged', async () => {
    const b = await business();
    const juan = await b.customer({ taxId: '131-23456-9', creditTermsDays: 15 });
    expect(juan).toMatchObject({ taxId: '131234569', creditTermsDays: 15, openMinor: '0' });
    const res = await b.sell({ kind: 'credit', customerId: juan.id });
    expect(res.statusCode).toBe(201);
    expect(res.json().sale).toMatchObject({
      kind: 'credit',
      reference: 'F-000001',
      customerName: 'Ferretería Juan',
      soldOn: '2026-11-10',
      dueOn: '2026-11-25',
      totalMinor: '1200000',
      outstandingMinor: '1200000',
      state: 'open',
      lines: [{ lineNo: 1, description: 'Cemento', quantity: '10', unitPriceMinor: '120000', amountMinor: '1200000', revenueAccountId: b.ids.sales }],
    });
    expect(await b.balance('sales')).toBe('1200000');
    expect(await b.balance('receivables')).toBe('1200000');
    expect(await b.balance('cash_register')).toBe('0');
    expect(await b.balance('bank')).toBe('0');
    // FR-083: the customer's history and what they owe.
    const detail = (await request('GET', `/v1/spaces/${b.space}/customers/${juan.id}`, undefined, b.cookie)).json();
    expect(detail.customer).toMatchObject({ openMinor: '1200000', invoiceCount: 1 });
    expect(detail.sales.map((s: { reference: string }) => s.reference)).toEqual(['F-000001']);
  });

  it('a cash sale is revenue and money in, with no receivable', async () => {
    const b = await business();
    const res = await b.sell({ kind: 'cash', moneyAccountId: b.ids.cash_register, lines: [{ description: 'Refresco', quantity: '24', unitPriceMinor: '5000' }] });
    expect(res.json().sale).toMatchObject({ kind: 'cash', reference: 'R-000001', state: 'paid', outstandingMinor: '0', totalMinor: '120000', customerId: null, dueOn: null });
    expect(await b.balance('cash_register')).toBe('120000');
    expect(await b.balance('sales')).toBe('120000');
    expect(await b.balance('receivables')).toBe('0');
  });

  it('the month separates revenue into money received and money owed', async () => {
    const b = await business();
    const juan = await b.customer();
    await b.sell({ kind: 'credit', customerId: juan.id });
    await b.sell({ kind: 'cash', moneyAccountId: b.ids.bank, lines: [{ description: 'Pintura', quantity: '2', unitPriceMinor: '150000' }] });
    const m = (await request('GET', `/v1/spaces/${b.space}/sales?month=2026-11`, undefined, b.cookie)).json();
    expect(m).toMatchObject({ month: '2026-11', revenueMinor: '1500000', cashMinor: '300000', creditMinor: '1200000' });
    expect(m.sales.map((s: { reference: string }) => s.reference)).toEqual(['R-000001', 'F-000001']);
  });

  it('quantities to the thousandth and prices to the cent, rounded half up; revenue grouped by account', async () => {
    const b = await business();
    const services = (await request('POST', `/v1/spaces/${b.space}/categories`, { type: 'income', name: 'Servicios' }, b.cookie, freshKey())).json().account.id;
    const res = await b.sell({
      kind: 'cash',
      moneyAccountId: b.ids.cash_register,
      lines: [
        { description: 'Queso', quantity: '1.5', unitPriceMinor: '33333' },
        { description: 'Arroz', quantity: '0.250', unitPriceMinor: '4000' },
        { description: 'Entrega', quantity: '1', unitPriceMinor: '20000', revenueAccountId: services },
      ],
    });
    expect(res.json().sale.lines.map((l: { quantity: string; amountMinor: string }) => [l.quantity, l.amountMinor])).toEqual([
      ['1.5', '50000'],
      ['0.25', '1000'],
      ['1', '20000'],
    ]);
    expect(res.json().sale.totalMinor).toBe('71000');
    const entry = (await request('GET', `/v1/spaces/${b.space}/entries`, undefined, b.cookie)).json().entries[0];
    expect(entry.lines).toHaveLength(3);
  });

  it('refuses what is not a sale of either kind', async () => {
    const b = await business();
    const juan = await b.customer();
    const code = async (body: Record<string, unknown>) => (await b.sell(body)).json().error?.code;
    expect(await code({ kind: 'credit' })).toBe('customer_required');
    expect(await code({ kind: 'credit', customerId: juan.id, moneyAccountId: b.ids.bank })).toBe('money_not_allowed');
    expect(await code({ kind: 'cash' })).toBe('money_account_required');
    expect(await code({ kind: 'cash', moneyAccountId: b.ids.cash_register, dueOn: '2026-12-01' })).toBe('due_not_allowed');
    expect(await code({ kind: 'cash', moneyAccountId: b.ids.receivables })).toBe('account_not_money');
    expect(await code({ kind: 'credit', customerId: juan.id, dueOn: '2026-11-01' })).toBe('due_before_sale');
    expect(await code({ kind: 'cash', moneyAccountId: b.ids.bank, lines: [{ description: 'X', quantity: '1.2345', unitPriceMinor: '1' }] })).toBe('quantity_invalid');
    expect(await code({ kind: 'cash', moneyAccountId: b.ids.bank, lines: [{ description: 'Regalo', quantity: '1', unitPriceMinor: '0' }] })).toBe('total_not_positive');
    expect(await code({ kind: 'cash', moneyAccountId: b.ids.bank, lines: [{ description: 'X', quantity: '1', unitPriceMinor: '1', revenueAccountId: b.ids.rent }] })).toBe('not_revenue_account');
    expect(await code({ kind: 'cash', moneyAccountId: b.ids.bank, soldOn: '2026-11-20' })).toBe('date_in_future');
    // A typed reference is the business's own — an NCF, say — and is unique in the space.
    expect((await b.sell({ kind: 'credit', customerId: juan.id, reference: 'B0100000001' })).json().sale.reference).toBe('B0100000001');
    expect(await code({ kind: 'credit', customerId: juan.id, reference: 'B0100000001' })).toBe('reference_taken');
    await request('PATCH', `/v1/spaces/${b.space}/customers/${juan.id}`, { archived: true }, b.cookie);
    expect(await code({ kind: 'credit', customerId: juan.id })).toBe('customer_archived');
    expect((await request('POST', `/v1/spaces/${b.space}/customers`, { name: 'X', taxId: '123' }, b.cookie, freshKey())).statusCode).toBe(400);
  });

  it('an RNC or cédula whose check digit does not agree is refused unless confirmed as copied exactly', async () => {
    const b = await business();
    const add = (body: Record<string, unknown>) => request('POST', `/v1/spaces/${b.space}/customers`, { name: 'Cliente', ...body }, b.cookie, freshKey());
    // 1-31-23456-7: one digit off from the real check digit (9).
    const typo = await add({ taxId: '1-31-23456-7' });
    expect(typo.statusCode).toBe(422);
    expect(typo.json().error).toMatchObject({ code: 'tax_id_check_digit', details: { kind: 'rnc' } });
    const cedulaTypo = await add({ taxId: '001-1391825-3' });
    expect(cedulaTypo.json().error).toMatchObject({ code: 'tax_id_check_digit', details: { kind: 'cedula' } });
    // A good cédula passes, and says so.
    expect((await add({ taxId: '001-1391825-4' })).json().customer).toMatchObject({ taxId: '00113918254', taxIdCheckDigitOk: true });
    // Some genuine older numbers fail the check: kept on the person's word, and flagged.
    const kept = (await add({ taxId: '131234567', taxIdConfirmed: true })).json().customer;
    expect(kept).toMatchObject({ taxId: '131234567', taxIdCheckDigitOk: false });
    expect(kept).not.toHaveProperty('taxIdConfirmed');
    // Editing checks the same way; and a supplier too.
    expect((await request('PATCH', `/v1/spaces/${b.space}/customers/${kept.id}`, { taxId: '101001234' }, b.cookie)).json().error.code).toBe('tax_id_check_digit');
    expect((await request('PATCH', `/v1/spaces/${b.space}/customers/${kept.id}`, { taxId: '101001232' }, b.cookie)).json().customer.taxIdCheckDigitOk).toBe(true);
    expect((await request('POST', `/v1/spaces/${b.space}/suppliers`, { name: 'Suplidor', taxId: '101001234' }, b.cookie, freshKey())).json().error.code).toBe('tax_id_check_digit');
  });

  it('is recorded once per key, and numbered without gaps per kind', async () => {
    const b = await business();
    const juan = await b.customer();
    const key = freshKey();
    const first = (await b.sell({ kind: 'credit', customerId: juan.id }, key)).json().sale;
    expect((await b.sell({ kind: 'credit', customerId: juan.id }, key)).json().sale.id).toBe(first.id);
    expect((await b.sell({ kind: 'credit', customerId: juan.id, note: 'otra' }, key)).json().error.code).toBe('idempotency_key_reused');
    expect((await b.sell({ kind: 'credit', customerId: juan.id })).json().sale.reference).toBe('F-000002');
    expect((await b.sell({ kind: 'cash', moneyAccountId: b.ids.bank })).json().sale.reference).toBe('R-000001');
  });

  it('available money counts open invoices due within the horizon', async () => {
    const b = await business();
    const juan = await b.customer();
    await b.sell({ kind: 'credit', customerId: juan.id, dueOn: '2026-11-25' });
    await b.sell({ kind: 'credit', customerId: juan.id, soldOn: '2026-10-01', dueOn: '2026-10-31' }); // already late
    await b.sell({ kind: 'credit', customerId: juan.id, dueOn: '2027-01-15' }); // after the month
    const month = (await request('GET', `/v1/spaces/${b.space}/available-money?horizon=month`, undefined, b.cookie)).json();
    const receivables = month.components.find((c: { key: string }) => c.key === 'receivables');
    expect(receivables.amountMinor).toBe('1200000');
    expect(receivables.invoices.map((i: { reference: string }) => i.reference)).toEqual(['F-000001']);
    expect(month.confidence).toEqual({ level: 'complete', reasons: [] });
  });

  it('belongs to a business', async () => {
    const b = await business();
    const own = ((await request('GET', '/v1/spaces', undefined, b.cookie)).json().spaces as { id: string; kind: string }[]).find((s) => s.kind === 'personal')!.id;
    expect((await request('GET', `/v1/spaces/${own}/sales`, undefined, b.cookie)).json().error.code).toBe('business_only');
    const outsider = await signedIn('pedro@example.com');
    expect((await request('GET', `/v1/spaces/${b.space}/customers`, undefined, outsider)).statusCode).toBe(403);
  });
});

// ---- Quick win: ITBIS on sale lines -------------------------------------------------------------

describe('ITBIS on a sale', () => {
  it('adds the tax on top of the net price, at the rule set’s rates, and owes it to the DGII', async () => {
    const b = await business();
    const profile = await b.registered();
    const juan = await b.customer();
    const res = await b.sell({
      kind: 'credit',
      customerId: juan.id,
      lines: [
        { description: 'Cemento', quantity: '10', unitPriceMinor: '100000', itbis: 'general' }, // RD$10,000 + 18 %
        { description: 'Yogur', quantity: '3', unitPriceMinor: '10050', itbis: 'reduced' }, // RD$301.50 + 16 % = 48.24
        { description: 'Arroz', quantity: '1', unitPriceMinor: '50000', itbis: 'exempt' },
        { description: 'Sin tasa', quantity: '1', unitPriceMinor: '10000' },
      ],
    });
    expect(res.statusCode).toBe(201);
    const sale = res.json().sale;
    expect(sale.itbisMinor).toBe('184824');
    expect(sale.totalMinor).toBe(String(1000000 + 30150 + 50000 + 10000 + 184824));
    expect(sale.itbisRuleSetId).toEqual(expect.any(String));
    expect(sale.taxProfileId).toBe(profile.id);
    expect(sale.lines.map((l: { itbisTreatment: string | null; itbisBp: number | null; itbisMinor: string }) => [l.itbisTreatment, l.itbisBp, l.itbisMinor])).toEqual([
      ['general', 1800, '180000'],
      ['reduced', 1600, '4824'],
      ['exempt', null, '0'],
      [null, null, '0'],
    ]);
    // Revenue is the net; the customer owes the total; the tax is a liability.
    expect(await b.balance('sales')).toBe('1090150');
    expect(await b.balance('itbis_payable')).toBe('184824');
    expect(await b.balance('receivables')).toBe(sale.totalMinor);
    expect(sale.outstandingMinor).toBe(sale.totalMinor);
  });

  it('a sale with no rated line never asks for the rule set; a rated one is refused when the set may not calculate', async () => {
    const b = await business();
    await b.registered();
    // A defect is being handled in the ITBIS rule set: it is contained, and calculates nothing new.
    await t.db.execute(sql`insert into rule_incidents (rule_set_id, defect, opened_at) select id, 'Prueba: la tasa general está en duda.', now() from rule_sets where domain = 'itbis' and status = 'active'`);
    const cookie = b.cookie;
    const sell = (itbis?: string) =>
      request('POST', `/v1/spaces/${b.space}/sales`, { kind: 'cash', moneyAccountId: b.ids.cash_register, soldOn: '2026-11-10', lines: [{ description: 'Cemento', quantity: '1', unitPriceMinor: '100000', ...(itbis ? { itbis } : {}) }] }, cookie, freshKey());
    expect((await sell('exempt')).statusCode).toBe(201);
    expect((await sell()).statusCode).toBe(201);
    const refused = await sell('general');
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.code).toBe('rule_set_contained');
    expect((await sell('vat')).statusCode).toBe(400);
  });
});

// ---- Quick win: NCF format ----------------------------------------------------------------------

describe('an NCF reference', () => {
  it('is checked when it is written as one, kept in capitals, and said by its type', async () => {
    const b = await business();
    const cash = (reference: string) => b.sell({ kind: 'cash', moneyAccountId: b.ids.cash_register, reference });
    const ok = await cash('b0100000007');
    expect(ok.statusCode).toBe(201);
    expect(ok.json().sale).toMatchObject({ reference: 'B0100000007', ncf: { series: 'B', type: '01', kind: 'fiscal_credit' } });
    expect((await cash('E320000000001')).json().sale.ncf).toMatchObject({ series: 'E', kind: 'consumer' });
    // Not an NCF at all: passes as it is.
    expect((await cash('F-000777')).json().sale).toMatchObject({ reference: 'F-000777', ncf: null });
    // Written as one, but wrong.
    expect((await cash('B010000007')).json().error).toMatchObject({ code: 'ncf_invalid', details: { problem: 'length' } });
    expect((await cash('B0900000007')).json().error).toMatchObject({ code: 'ncf_invalid', details: { problem: 'type' } });
    expect((await cash('B01-0000007')).json().error).toMatchObject({ code: 'ncf_invalid', details: { problem: 'characters' } });
    // A credit note, or a comprobante the buyer issues, is not what a sale carries.
    expect((await cash('B0400000001')).json().error).toMatchObject({ code: 'ncf_wrong_type', details: { kind: 'credit_note' } });
    expect((await cash('B1100000001')).json().error).toMatchObject({ code: 'ncf_wrong_type', details: { kind: 'purchases' } });
  });
});
