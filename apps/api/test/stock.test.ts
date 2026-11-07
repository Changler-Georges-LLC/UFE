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
const freshKey = () => `stock-test-${++keys}-0000`;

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
  const post = (path: string, body: Record<string, unknown>, key = freshKey()) => request('POST', `/v1/spaces/${space}/${path}`, body, cookie, key);
  const item = async (body: Record<string, unknown> = {}) => {
    const res = await post('items', { name: 'Arroz Campos 10 lb', unit: 'saco', kind: 'tracked', costMinor: '5000', priceMinor: '8000', ...body });
    if (res.statusCode !== 201) throw new Error(res.body);
    return res.json().item;
  };
  const buy = (itemId: string, quantity: string, costMinor: string, key?: string) => post(`items/${itemId}/purchases`, { quantity, costMinor, moneyAccountId: ids.bank, purchasedOn: '2026-11-10' }, key);
  const sell = (lines: Record<string, unknown>[]) => post('sales', { kind: 'cash', moneyAccountId: ids.cash_register, soldOn: '2026-11-12', lines });
  const stock = async () => (await request('GET', `/v1/spaces/${space}/items`, undefined, cookie)).json();
  const controls = async () => (await request('GET', `/v1/spaces/${space}/controls`, undefined, cookie)).json();
  return { cookie, space, ids, balance, post, item, buy, sell, stock, controls };
}

// The test clock reads 2026-11-14.
describe('US-047 stock bought and sold, at cost', () => {
  it('AC-09.1: ten units bought for RD$500, sold for RD$800 — revenue RD$800, cost of goods RD$500, stock down by ten', async () => {
    const b = await business();
    const arroz = await b.item();
    expect(arroz).toMatchObject({ kind: 'tracked', onHandQuantity: '0', valueMinor: '0' });
    expect((await b.buy(arroz.id, '10', '50000')).json().item).toMatchObject({ onHandQuantity: '10', valueMinor: '50000', averageCostMinor: '5000', lastPurchasedOn: '2026-11-10' });
    expect(await b.balance('inventory')).toBe('50000');
    expect(await b.balance('bank')).toBe('-50000');

    const sale = (await b.sell([{ description: 'Arroz', quantity: '10', unitPriceMinor: '8000', itemId: arroz.id }])).json().sale;
    expect(sale).toMatchObject({ totalMinor: '80000', costOfGoodsMinor: '50000', lines: [expect.objectContaining({ itemId: arroz.id })] });
    expect(await b.balance('sales')).toBe('80000');
    expect(await b.balance('cost_of_sales')).toBe('50000');
    expect(await b.balance('inventory')).toBe('0');
    expect((await b.stock()).items[0]).toMatchObject({ onHandQuantity: '0', valueMinor: '0' });

    // FR-096: two entries, one operation — the sale, and its cost.
    const entries = (await request('GET', `/v1/spaces/${b.space}/entries`, undefined, b.cookie)).json().entries as { description: string }[];
    expect(entries.map((e) => e.description)).toEqual(expect.arrayContaining(['Costo de venta R-000001', 'Venta de contado R-000001']));
    const history = (await request('GET', `/v1/spaces/${b.space}/items/${arroz.id}`, undefined, b.cookie)).json().movements;
    expect(history.map((m: { kind: string; quantity: string; valueMinor: string; reference: string | null }) => [m.kind, m.quantity, m.valueMinor, m.reference])).toEqual([
      ['sale', '-10', '-50000', 'R-000001'],
      ['purchase', '10', '50000', null],
    ]);
    expect((await b.controls()).controls.every((c: { matches: boolean }) => c.matches)).toBe(true);
  });

  it('FR-098: stock is valued at weighted average, bought for cash or on a supplier bill, and the valuation names its method', async () => {
    const b = await business();
    const arroz = await b.item();
    await b.buy(arroz.id, '10', '50000');
    const supplier = (await b.post('suppliers', { name: 'Distribuidora Corripio' })).json().supplier.id;
    const bill = await b.post('bills', { supplierId: supplier, billedOn: '2026-11-13', lines: [{ description: 'Arroz', amountMinor: '70000', itemId: arroz.id, quantity: '10' }] });
    expect(bill.json().bill.lines[0]).toMatchObject({ itemId: arroz.id, quantity: '10', expenseAccountId: b.ids.inventory });
    expect(await b.balance('payables')).toBe('70000');
    expect(await b.balance('inventory')).toBe('120000');

    const view = await b.stock();
    expect(view).toMatchObject({ method: 'weighted_average', costsAsOf: '2026-11-13', valueMinor: '120000' });
    expect(view.items[0]).toMatchObject({ onHandQuantity: '20', averageCostMinor: '6000' });

    expect((await b.sell([{ description: 'Arroz', quantity: '5', unitPriceMinor: '8000', itemId: arroz.id }])).json().sale.costOfGoodsMinor).toBe('30000');
    expect((await b.sell([{ description: 'Arroz', quantity: '15', unitPriceMinor: '8000', itemId: arroz.id }])).json().sale.costOfGoodsMinor).toBe('90000');
    expect(await b.balance('inventory')).toBe('0');
    expect((await b.controls()).controls.every((c: { matches: boolean }) => c.matches)).toBe(true);
  });

  it('rounds each sale half up and leaves no cent behind when the last unit goes', async () => {
    const b = await business();
    const queso = await b.item({ name: 'Queso de freír', unit: 'libra' });
    await b.buy(queso.id, '3', '10000');
    const cost = async () => (await b.sell([{ description: 'Queso', quantity: '1', unitPriceMinor: '6000', itemId: queso.id }])).json().sale.costOfGoodsMinor;
    expect([await cost(), await cost(), await cost()]).toEqual(['3333', '3334', '3333']);
    expect(await b.balance('inventory')).toBe('0');
    // Fractions of a unit are stock too.
    await b.buy(queso.id, '2.5', '25000');
    expect((await b.sell([{ description: 'Queso', quantity: '0.75', unitPriceMinor: '12000', itemId: queso.id }])).json().sale.costOfGoodsMinor).toBe('7500');
    expect((await b.stock()).items[0]).toMatchObject({ onHandQuantity: '1.75', valueMinor: '17500' });
  });

  it('refuses to sell more than is on hand, and writes nothing', async () => {
    const b = await business();
    const arroz = await b.item();
    await b.buy(arroz.id, '4', '20000');
    const res = await b.sell([{ description: 'Arroz', quantity: '5', unitPriceMinor: '8000', itemId: arroz.id }]);
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatchObject({ code: 'insufficient_stock', details: { itemId: arroz.id, onHand: '4' } });
    expect(await b.balance('sales')).toBe('0');
    expect(await b.balance('inventory')).toBe('20000');
    expect((await request('GET', `/v1/spaces/${b.space}/sales`, undefined, b.cookie)).json().sales).toHaveLength(0);
  });

  it('a service-only item is sold with no stock and no cost of goods', async () => {
    const b = await business();
    const entrega = await b.item({ name: 'Entrega a domicilio', unit: 'servicio', kind: 'service' });
    expect(entrega).toMatchObject({ kind: 'service', onHandQuantity: null, valueMinor: null });
    expect((await b.buy(entrega.id, '1', '100')).json().error.code).toBe('item_not_tracked');
    const sale = (await b.sell([{ description: 'Entrega', quantity: '1', unitPriceMinor: '15000', itemId: entrega.id }])).json().sale;
    expect(sale).toMatchObject({ totalMinor: '15000', costOfGoodsMinor: null });
    expect(await b.balance('cost_of_sales')).toBe('0');
  });

  it('keeps items honest: one name each, a kind fixed by its history, each purchase recorded once', async () => {
    const b = await business();
    const arroz = await b.item();
    expect((await b.post('items', { name: 'ARROZ CAMPOS 10 LB', unit: 'saco', kind: 'tracked' })).json().error.code).toBe('item_name_taken');
    const key = freshKey();
    const first = (await b.buy(arroz.id, '10', '50000', key)).json().item;
    expect((await b.buy(arroz.id, '10', '50000', key)).json().item).toEqual(first);
    expect((await b.buy(arroz.id, '11', '50000', key)).json().error.code).toBe('idempotency_key_reused');
    expect(await b.balance('inventory')).toBe('50000');
    const edit = (body: Record<string, unknown>) => request('PATCH', `/v1/spaces/${b.space}/items/${arroz.id}`, body, b.cookie);
    expect((await edit({ kind: 'service' })).json().error.code).toBe('item_has_stock_history');
    expect((await edit({ priceMinor: '8500', name: 'Arroz 10 lb' })).json().item).toMatchObject({ priceMinor: '8500', name: 'Arroz 10 lb' });
    expect((await b.buy(arroz.id, '0', '100')).json().error.code).toBe('quantity_invalid');
    // Inventory moves only with stock — never by a hand-written line.
    const manual = await b.post('entries', { date: '2026-11-12', description: 'Ajuste', lines: [{ accountId: b.ids.inventory, direction: 'debit', amountMinor: '100' }, { accountId: b.ids.bank, direction: 'credit', amountMinor: '100' }] });
    expect(manual.json().error.code).toBe('control_account');
    // A bill line with a quantity is stock; one without an item cannot carry one.
    const supplier = (await b.post('suppliers', { name: 'Distribuidora Corripio' })).json().supplier.id;
    expect((await b.post('bills', { supplierId: supplier, lines: [{ description: 'Luz', amountMinor: '100', quantity: '2' }] })).json().error.code).toBe('quantity_without_item');
    expect((await b.post('bills', { supplierId: supplier, lines: [{ description: 'Arroz', amountMinor: '100', itemId: arroz.id }] })).json().error.code).toBe('quantity_invalid');
    // Another business's item does not exist here.
    const other = await business('pedro@example.com');
    expect((await other.sell([{ description: 'Arroz', quantity: '1', unitPriceMinor: '100', itemId: arroz.id }])).json().error.code).toBe('item_not_found');
    expect((await request('GET', `/v1/spaces/${other.space}/items/${arroz.id}`, undefined, other.cookie)).statusCode).toBe(404);
  });
});
