import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { fifoCostOut, fifoValue } from '../src/business/stock';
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
type ClassView = { id: string | null; name: string | null; method: string; current: { version: number; decidedOn: string; reviewerName: string } | null; bookMinor: string; costsAsOf: string | null; consequences: { method: string; valueMinor: string; effectMinor: string }[]; history: { version: number; method: string; effectMinor: string; entryId: string | null; reviewerName: string }[] };

async function trader(email = 'trader@example.com') {
  const cookie = await signedIn(email);
  const space: string = (await request('POST', '/v1/spaces', { kind: 'business', name: 'Distribuidora Peña' }, cookie)).json().space.id;
  const list = async (): Promise<Acc[]> => (await request('GET', `/v1/spaces/${space}/accounts`, undefined, cookie)).json().accounts;
  const ids = Object.fromEntries((await list()).filter((a) => a.templateKey).map((a) => [a.templateKey, a.id])) as Record<string, string>;
  const balance = async (key: string) => (await list()).find((a) => a.id === ids[key])!.balanceMinor;
  const call = (method: 'GET' | 'POST' | 'PUT', path: string, body?: Record<string, unknown>, key?: string) => request(method, `/v1/spaces/${space}/${path}`, body, cookie, key);
  const ok = async (method: 'GET' | 'POST' | 'PUT', path: string, body?: Record<string, unknown>, key?: string) => {
    const res = await call(method, path, body, key);
    if (res.statusCode >= 300) throw new Error(`${path}: ${res.body}`);
    return res.statusCode === 204 ? null : res.json();
  };
  const item = async (name: string) => (await ok('POST', 'items', { name, unit: 'galón', kind: 'tracked', costMinor: '10000', priceMinor: '20000' }, freshKey())).item;
  const buy = (itemId: string, quantity: string, costMinor: string, purchasedOn: string) => ok('POST', `items/${itemId}/purchases`, { quantity, costMinor, moneyAccountId: ids.bank, purchasedOn }, freshKey());
  const sell = async (itemId: string, quantity: string, soldOn: string) =>
    (await ok('POST', 'sales', { kind: 'cash', moneyAccountId: ids.cash_register, soldOn, lines: [{ description: 'Venta', quantity, unitPriceMinor: '20000', itemId }] }, freshKey())).sale;
  const valuation = async (): Promise<ClassView[]> => (await ok('GET', 'valuation')).classes;
  const controls = async () => (await call('GET', 'controls')).json();
  return { cookie, space, ids, balance, call, ok, item, buy, sell, valuation, controls };
}

/** Ten bought at RD$100, ten at RD$140, ten sold at the average: ten left, worth RD$1,200 by average, RD$1,400 by FIFO. */
async function aceite() {
  const x = await trader();
  const oil = await x.item('Aceite de motor');
  await x.buy(oil.id, '10', '100000', '2026-11-02');
  await x.buy(oil.id, '10', '140000', '2026-11-05');
  const sale = await x.sell(oil.id, '10', '2026-11-08');
  return { ...x, oil, sale };
}

// The test clock reads 2026-11-14.
describe('US-122 a valuation method per class, and its consequence', () => {
  it('FIFO takes the oldest layers first and never loses a cent in a partial layer', () => {
    const flows = [
      { quantityMilli: 3000n, valueMinor: 100n },
      { quantityMilli: 2000n, valueMinor: 90n },
      { quantityMilli: -1000n, valueMinor: -33n },
    ];
    expect(fifoValue(flows)).toBe(157n);
    expect(fifoCostOut(flows, 2000n)).toBe(67n);
    expect(fifoCostOut(flows, 1000n) + fifoCostOut([...flows, { quantityMilli: -1000n, valueMinor: -33n }], 1000n)).toBe(67n);
    // A value-only movement makes no layer.
    expect(fifoValue([...flows, { quantityMilli: 0n, valueMinor: 5n }])).toBe(157n);
  });

  it('the consequence is shown before anything is chosen: each method’s value and what adopting it would post', async () => {
    const x = await aceite();
    expect(x.sale.costOfGoodsMinor).toBe('120000');
    const [none] = await x.valuation();
    expect(none).toMatchObject({ id: null, method: 'weighted_average', current: null, bookMinor: '120000', costsAsOf: '2026-11-05' });
    expect(none!.consequences).toEqual([
      { method: 'weighted_average', valueMinor: '120000', effectMinor: '0' },
      { method: 'fifo', valueMinor: '140000', effectMinor: '20000' },
    ]);
  });

  it('FR-281, FR-283: adopting FIFO is dated, names its reviewer, posts its effect today and restates nothing before', async () => {
    const x = await aceite();
    expect((await x.call('POST', 'valuation/methods', { classId: null, method: 'fifo' })).statusCode).toBe(400);
    const before = await t.db.execute(sql`select md5(string_agg(e.id::text || e.entry_date || l.amount_minor || l.direction, ',' order by e.id, l.line_no)) as h from journal_entries e join journal_lines l on l.entry_id = e.id where e.space_id = ${x.space}`);
    const classes: ClassView[] = (await x.ok('POST', 'valuation/methods', { classId: null, method: 'fifo', reviewerName: 'Lic. Marta Peña', reason: 'Refleja mejor el costo de reposición' })).classes;
    const v = classes[0]!;
    expect(v).toMatchObject({ method: 'fifo', current: { version: 1, decidedOn: '2026-11-14', reviewerName: 'Lic. Marta Peña' }, bookMinor: '140000' });
    expect(v.history[0]).toMatchObject({ method: 'fifo', effectMinor: '20000' });
    // FR-283: the effect is one entry, today — the earlier ones hash exactly as before.
    const after = await t.db.execute(sql`select md5(string_agg(e.id::text || e.entry_date || l.amount_minor || l.direction, ',' order by e.id, l.line_no)) as h from journal_entries e join journal_lines l on l.entry_id = e.id where e.space_id = ${x.space} and e.id <> ${v.history[0]!.entryId}`);
    expect(after.rows).toEqual(before.rows);
    expect(await x.balance('inventory')).toBe('140000');
    expect(await x.balance('inventory_method_effect')).toBe('-20000');
    expect((await x.controls()).controls.find((c: { control: string }) => c.control === 'inventory')).toMatchObject({ matches: true });

    // From now on, FIFO: the next sale takes the RD$140 layer first.
    await x.buy(x.oil.id, '10', '160000', '2026-11-10');
    const sale = await x.sell(x.oil.id, '5', '2026-11-12');
    expect(sale.costOfGoodsMinor).toBe('70000');
    expect((await x.controls()).controls.find((c: { control: string }) => c.control === 'inventory')).toMatchObject({ matches: true });

    // AC-28.1 / FR-282: every value names its method and the date of its costs.
    const stock = (await x.call('GET', 'items')).json();
    expect(stock).toMatchObject({ method: 'fifo', costsAsOf: '2026-11-10' });
    expect(stock.items[0]).toMatchObject({ method: 'fifo', valueMinor: '230000' });

    // Back to the average: the same total, so nothing to post — but still a version, dated and reviewed.
    const back: ClassView[] = (await x.ok('POST', 'valuation/methods', { classId: null, method: 'weighted_average', reviewerName: 'Lic. Marta Peña' })).classes;
    expect(back[0]!.history.map((h) => [h.version, h.method, h.effectMinor, h.entryId])).toEqual([
      [1, 'fifo', '20000', v.history[0]!.entryId],
      [2, 'weighted_average', '0', null],
    ]);
    expect((await x.call('POST', 'valuation/methods', { classId: null, method: 'weighted_average', reviewerName: 'Lic. Marta Peña' })).json().error.code).toBe('method_unchanged');
    await expect(t.db.execute(sql`update valuation_methods set reviewer_name = 'Otra' where space_id = ${x.space}`)).rejects.toThrow();
  });

  it('FR-281: classes choose their own methods; an item with stock cannot slip into another method by changing class', async () => {
    const x = await aceite();
    const { itemClass } = await x.ok('POST', 'item-classes', { name: 'Lubricantes' });
    await x.ok('POST', 'valuation/methods', { classId: itemClass.id, method: 'fifo', reviewerName: 'Lic. Marta Peña' });
    expect((await x.call('PUT', `items/${x.oil.id}/class`, { classId: itemClass.id })).json().error.code).toBe('class_change_changes_method');
    const filter = await x.item('Filtro de aceite');
    expect((await x.call('PUT', `items/${filter.id}/class`, { classId: itemClass.id })).statusCode).toBe(204);
    const classes = await x.valuation();
    expect(classes.map((c) => [c.name, c.method])).toEqual([
      [null, 'weighted_average'],
      ['Lubricantes', 'fifo'],
    ]);
    const stock = (await x.call('GET', 'items')).json();
    expect(stock.method).toBe('mixed');
    expect(stock.items.find((i: { id: string }) => i.id === filter.id)).toMatchObject({ method: 'fifo', classId: itemClass.id });
    expect((await x.call('POST', 'item-classes', { name: 'lubricantes' })).json().error.code).toBe('class_name_taken');
  });

  it('a restored copy keeps the method versions, their effect and the stock value they left', async () => {
    const x = await aceite();
    await x.ok('POST', 'valuation/methods', { classId: null, method: 'fifo', reviewerName: 'Lic. Marta Peña' });
    const original = await x.valuation();
    const archive = (await request('POST', `/v1/spaces/${x.space}/export`, {}, x.cookie)).rawPayload;
    const res = await t.app.inject({ method: 'POST', url: '/v1/restore', payload: archive, headers: { cookie: `${SESSION_COOKIE}=${x.cookie}`, 'content-type': 'application/zip' } });
    expect(res.statusCode).toBe(201);
    const copy = (await request('GET', `/v1/spaces/${res.json().spaces[0].id}/valuation`, undefined, x.cookie)).json().classes;
    const strip = (v: unknown) => JSON.stringify(v).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, 'id');
    expect(strip(copy)).toBe(strip(original));
  });
});

