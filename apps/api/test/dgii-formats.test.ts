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
const freshKey = () => `dgii-test-${++keys}-0000`;

function request(method: 'GET' | 'POST', url: string, payload?: unknown, cookie?: string, key?: string) {
  return t.app.inject({
    method,
    url,
    ...(payload === undefined ? {} : { payload: payload as object }),
    headers: { ...(cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {}), ...(key ? { 'idempotency-key': key } : {}) },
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

async function business() {
  const cookie = await signedIn('dona@example.com');
  const space: string = (await request('POST', '/v1/spaces', { kind: 'business', name: 'Colmado Doña Rosa' }, cookie)).json().space.id;
  const accounts = (await request('GET', `/v1/spaces/${space}/accounts`, undefined, cookie)).json().accounts as { id: string; templateKey: string | null }[];
  const ids = Object.fromEntries(accounts.filter((a) => a.templateKey).map((a) => [a.templateKey, a.id])) as Record<string, string>;
  const profile = async () => {
    const d = (await request('POST', `/v1/spaces/${space}/tax-determinations`, { legal_form: 'company', regime: 'ordinary', itbis: 'yes' }, cookie, freshKey())).json().determination;
    await request('POST', `/v1/spaces/${space}/tax-profile`, { determinationId: d.id, taxId: '131234569', effectiveFrom: '2026-01-01' }, cookie);
  };
  const post = async (path: string, body: unknown) => {
    const res = await request('POST', `/v1/spaces/${space}${path}`, body, cookie, freshKey());
    if (res.statusCode >= 300) throw new Error(res.body);
    return res.json();
  };
  const get = (path: string) => request('GET', `/v1/spaces/${space}${path}`, undefined, cookie);
  return { cookie, space, ids, profile, post, get };
}

// The test clock reads 2026-11-14.
describe('606 and 607 from the ledger, as Norma General 07-2018 lays them out', () => {
  it('606: one line per supplier bill with an NCF and a supplier RNC; the rest listed with why', async () => {
    const b = await business();
    await b.profile();
    const corripio = (await b.post('/suppliers', { name: 'Distribuidora Corripio', taxId: '101001232' })).supplier;
    const informal = (await b.post('/suppliers', { name: 'Don Pedro' })).supplier;
    await b.post('/bills', { supplierId: corripio.id, reference: 'B0100000011', billedOn: '2026-10-02', lines: [{ description: 'Mercancía', amountMinor: '100000', expenseAccountId: b.ids.cost_of_sales, itbis: 'general' }] });
    const luz = (await b.post('/bills', { supplierId: corripio.id, reference: 'B0100000012', billedOn: '2026-10-04', lines: [{ description: 'Luz', amountMinor: '50000', expenseAccountId: b.ids.utilities }] })).bill;
    await b.post(`/bills/${luz.id}/payments`, { moneyAccountId: b.ids.cash_register, paidOn: '2026-10-05' });
    const noNcf = (await b.post('/bills', { supplierId: corripio.id, reference: 'FAC-77', billedOn: '2026-10-06', lines: [{ description: 'Varios', amountMinor: '1000', expenseAccountId: b.ids.utilities }] })).bill;
    const noRnc = (await b.post('/bills', { supplierId: informal.id, reference: 'B0100000013', billedOn: '2026-10-07', lines: [{ description: 'Varios', amountMinor: '1000', expenseAccountId: b.ids.utilities }] })).bill;
    await b.post('/bills', { supplierId: corripio.id, reference: 'B0100000014', billedOn: '2026-11-01', lines: [{ description: 'Noviembre', amountMinor: '1000', expenseAccountId: b.ids.utilities }] });

    const res = await b.get('/dgii-formats/606?period=2026-10');
    expect(res.statusCode).toBe(200);
    const f = res.json().file;
    expect(f).toMatchObject({ format: '606', period: '2026-10', taxId: '131234569' });
    expect(f.rows.map((r: { line: string }) => r.line)).toEqual([
      '101001232|1|09|B0100000011||20261002||0.00|1000.00|1000.00|180.00||||180.00||||||||04',
      '101001232|1|02|B0100000012||20261004|20261005|500.00|0.00|500.00|0.00||||0.00||||||||01',
    ]);
    // Every line has the 23 fields of Anexo A.
    for (const r of f.rows) expect(r.line.split('|')).toHaveLength(23);
    expect(f.rows[0].suggested).toEqual(['purchase_type', 'goods_services']);
    expect(f.excluded).toEqual([
      { documentId: noNcf.id, reference: 'FAC-77', date: '2026-10-06', reason: 'no_ncf' },
      { documentId: noRnc.id, reference: 'B0100000013', date: '2026-10-07', reason: 'no_tax_id' },
    ]);
    expect(f.text).toBe(`606|131234569|202610|2\r\n${f.rows[0].line}\r\n${f.rows[1].line}\r\n`);

    const file = await b.get('/dgii-formats/606/file?period=2026-10');
    expect(file.headers['content-type']).toContain('text/plain');
    expect(file.headers['content-disposition']).toContain('DGII_F_606_131234569_202610.TXT');
    expect(file.body).toBe(f.text);
  });

  it('607: credit-invoice sales with the buyer’s RNC; consumer invoices only from RD$50,000 with an ID (Art. 4)', async () => {
    const b = await business();
    await b.profile();
    const juan = (await b.post('/customers', { name: 'Ferretería Juan', taxId: '131234569' })).customer;
    const ana = (await b.post('/customers', { name: 'Ana Pérez', taxId: '00113918254' })).customer;
    await b.post('/sales', { kind: 'credit', customerId: juan.id, reference: 'B0100000001', soldOn: '2026-10-05', lines: [{ description: 'Cemento', quantity: '1', unitPriceMinor: '100000', itbis: 'general' }] });
    await b.post('/sales', { kind: 'cash', moneyAccountId: b.ids.bank, customerId: ana.id, reference: 'B0200000001', soldOn: '2026-10-06', lines: [{ description: 'Varilla', quantity: '1', unitPriceMinor: '6000000' }] });
    const small = (await b.post('/sales', { kind: 'cash', moneyAccountId: b.ids.cash_register, reference: 'B0200000002', soldOn: '2026-10-07', lines: [{ description: 'Clavos', quantity: '1', unitPriceMinor: '50000' }] })).sale;
    const plain = (await b.post('/sales', { kind: 'cash', moneyAccountId: b.ids.cash_register, soldOn: '2026-10-08', lines: [{ description: 'Recibo', quantity: '1', unitPriceMinor: '10000' }] })).sale;
    const f = (await b.get('/dgii-formats/607?period=2026-10')).json().file;
    expect(f.rows.map((r: { line: string }) => r.line)).toEqual([
      '131234569|1|B0100000001||01|20261005||1000.00|180.00|||||||||||1180.00|||',
      '00113918254|2|B0200000001||01|20261006||60000.00|0.00|||||||||60000.00|||||',
    ]);
    for (const r of f.rows) expect(r.line.split('|')).toHaveLength(23);
    expect(f.excluded).toEqual([
      { documentId: small.id, reference: 'B0200000002', date: '2026-10-07', reason: 'consumer_below_threshold' },
      { documentId: plain.id, reference: plain.reference, date: '2026-10-08', reason: 'no_ncf' },
    ]);
    expect(f.text.startsWith('607|131234569|202610|2\r\n')).toBe(true);
  });

  it('needs the sender’s confirmed RNC, knows only the 606 and 607, and is a business’s own', async () => {
    const b = await business();
    expect((await b.get('/dgii-formats/606?period=2026-10')).json().error.code).toBe('tax_profile_unconfirmed');
    await b.profile();
    expect((await b.get('/dgii-formats/608?period=2026-10')).statusCode).toBe(404);
    expect((await b.get('/dgii-formats/606?period=2026-13')).statusCode).toBe(400);
    const other = await signedIn('luis@example.com');
    expect((await request('GET', `/v1/spaces/${b.space}/dgii-formats/606?period=2026-10`, undefined, other)).statusCode).toBe(403);
  });
});
