import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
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


type View = {
  locations: { id: string; name: string | null; isDefault: boolean }[];
  items: { itemId: string; totalQuantity: string; totalValueMinor: string; byLocation: { locationId: string; quantity: string; valueMinor: string }[]; inTransit: { quantity: string; valueMinor: string } }[];
  totals: { byLocation: { locationId: string; valueMinor: string }[]; inTransitMinor: string; totalMinor: string };
  transfers: { id: string; state: string }[];
  counts: { id: string; open: boolean; lines: { itemId: string; expected: string; counted: string; variance: string; resolution: string | null; reason: string | null }[] }[];
};

/** A shop with a warehouse: ten bought for the shop at RD$100, twenty for the warehouse at RD$130. */
async function twoPlaces() {
  const x = await trader('lugares@example.com');
  const view = async (): Promise<View> => x.ok('GET', 'stock-locations');
  const main = (await view()).locations.find((l) => l.isDefault)!.id;
  const { location } = await x.ok('POST', 'stock-locations', { name: 'Almacén' });
  const paint = await x.item('Pintura blanca');
  await x.ok('POST', `items/${paint.id}/purchases`, { quantity: '10', costMinor: '1000000', moneyAccountId: x.ids.bank, purchasedOn: '2026-11-02' }, freshKey());
  await x.ok('POST', `items/${paint.id}/purchases`, { quantity: '20', costMinor: '2600000', moneyAccountId: x.ids.bank, purchasedOn: '2026-11-03', locationId: location.id }, freshKey());
  return { ...x, view, main, store: location.id as string, paint };
}

const sums = (v: View) => {
  for (const i of v.items) {
    const q = i.byLocation.reduce((s, b) => s + Number(b.quantity), 0) + Number(i.inTransit.quantity);
    const val = i.byLocation.reduce((s, b) => s + BigInt(b.valueMinor), 0n) + BigInt(i.inTransit.valueMinor);
    expect(q).toBe(Number(i.totalQuantity));
    expect(val.toString()).toBe(i.totalValueMinor);
  }
  const all = v.totals.byLocation.reduce((s, b) => s + BigInt(b.valueMinor), 0n) + BigInt(v.totals.inTransitMinor);
  expect(all.toString()).toBe(v.totals.totalMinor);
};

// The test clock reads 2026-11-14.
describe('FR-285–FR-287 stock per location', () => {
  it('AC-28.3, FR-285: a stock total is the sum of its locations — quantities and values, exactly', async () => {
    const x = await twoPlaces();
    const v = await x.view();
    const item = v.items.find((i) => i.itemId === x.paint.id)!;
    expect(item).toMatchObject({ totalQuantity: '30', totalValueMinor: '3600000' });
    expect(item.byLocation.map((b) => [b.locationId === x.main ? 'main' : 'store', b.quantity])).toEqual([
      ['main', '10'],
      ['store', '20'],
    ]);
    sums(v);
    expect(v.totals.totalMinor).toBe(await x.balance('inventory'));
  });

  it('FR-286: a transfer moves no value — no entry — and is in transit until received', async () => {
    const x = await twoPlaces();
    const inventory = await x.balance('inventory');
    const entries = async () => (await t.db.execute(sql`select count(*)::int as n from journal_entries where space_id = ${x.space}`)).rows[0];
    const before = await entries();
    const { transfer } = await x.ok('POST', 'stock-transfers', { itemId: x.paint.id, fromLocationId: x.store, toLocationId: x.main, quantity: '5', sentOn: '2026-11-04' }, freshKey());
    expect(transfer).toMatchObject({ state: 'in_transit', quantity: '5' });
    let v = await x.view();
    let item = v.items.find((i) => i.itemId === x.paint.id)!;
    expect(item.byLocation.map((b) => b.quantity)).toEqual(['10', '15']);
    expect(item.inTransit.quantity).toBe('5');
    sums(v);
    expect(await entries()).toEqual(before);
    expect(await x.balance('inventory')).toBe(inventory);

    await x.ok('POST', `stock-transfers/${transfer.id}/receive`, { receivedOn: '2026-11-05' });
    v = await x.view();
    item = v.items.find((i) => i.itemId === x.paint.id)!;
    expect(item.byLocation.map((b) => b.quantity)).toEqual(['15', '15']);
    expect(item.inTransit.quantity).toBe('0');
    sums(v);
    expect((await x.call('POST', `stock-transfers/${transfer.id}/receive`, {})).json().error.code).toBe('transfer_received');
    // No more can be sent from a place than is there, and the record cannot be bent.
    expect((await x.call('POST', 'stock-transfers', { itemId: x.paint.id, fromLocationId: x.store, toLocationId: x.main, quantity: '16' }, freshKey())).json().error.code).toBe('insufficient_stock_at_location');
    await expect(t.db.execute(sql`update stock_transfers set quantity_milli = 1 where id = ${transfer.id}`)).rejects.toThrow();
  });

  it('FR-285: goods are sold from a place — no more than is there, though the business holds more', async () => {
    const x = await twoPlaces();
    const sell = (quantity: string, locationId?: string) =>
      x.call('POST', 'sales', { kind: 'cash', moneyAccountId: x.ids.cash_register, soldOn: '2026-11-08', ...(locationId ? { locationId } : {}), lines: [{ description: 'Pintura', quantity, unitPriceMinor: '200000', itemId: x.paint.id }] }, freshKey());
    expect((await sell('11')).json().error).toMatchObject({ code: 'insufficient_stock_at_location', details: { atLocation: '10' } });
    expect((await sell('31')).json().error.code).toBe('insufficient_stock');
    expect((await sell('15', x.store)).statusCode).toBe(201);
    const v = await x.view();
    expect(v.items[0]!.byLocation.map((b) => b.quantity)).toEqual(['10', '5']);
    sums(v);
    expect((await x.controls()).controls.find((c: { control: string }) => c.control === 'inventory')).toMatchObject({ matches: true });
  });

  it('FR-287: a count’s variance is adjusted into the books or carried with a reason — never left unexplained', async () => {
    const x = await twoPlaces();
    const brush = await x.item('Brocha');
    await x.ok('POST', `items/${brush.id}/purchases`, { quantity: '4', costMinor: '40000', moneyAccountId: x.ids.bank, purchasedOn: '2026-11-03', locationId: x.store }, freshKey());
    const { count } = await x.ok('POST', 'stock-counts', { locationId: x.store, countedOn: '2026-11-10', lines: [{ itemId: x.paint.id, counted: '18' }, { itemId: brush.id, counted: '4' }] }, freshKey());
    expect(count.open).toBe(true);
    expect(count.lines.map((l: View['counts'][0]['lines'][0]) => [l.expected, l.counted, l.variance, l.resolution])).toEqual([
      ['4', '4', '0', 'matched'],
      ['20', '18', '-2', null],
    ]);
    expect((await x.call('POST', `stock-counts/${count.id}/lines/${x.paint.id}/resolve`, { action: 'carry' })).json().error.code).toBe('reason_required');
    const shrinkBefore = BigInt(await x.balance('inventory_shrinkage'));
    const done = (await x.ok('POST', `stock-counts/${count.id}/lines/${x.paint.id}/resolve`, { action: 'adjust' })).count;
    expect(done.open).toBe(false);
    // Two short, at the average of RD$1,200: the shrinkage is RD$2,400, taken from the warehouse.
    expect(BigInt(await x.balance('inventory_shrinkage')) - shrinkBefore).toBe(240000n);
    const v = await x.view();
    expect(v.items.find((i) => i.itemId === x.paint.id)!.byLocation.map((b) => b.quantity)).toEqual(['10', '18']);
    sums(v);
    expect((await x.call('POST', `stock-counts/${count.id}/lines/${x.paint.id}/resolve`, { action: 'adjust' })).json().error.code).toBe('count_line_resolved');

    // Found three more than the books say, and the owner knows why: carried, with the reason kept.
    const { count: second } = await x.ok('POST', 'stock-counts', { locationId: x.main, lines: [{ itemId: x.paint.id, counted: '13' }] }, freshKey());
    const carried = (await x.ok('POST', `stock-counts/${second.id}/lines/${x.paint.id}/resolve`, { action: 'carry', reason: 'Tres galones son de un cliente, en depósito' })).count;
    expect(carried.lines[0]).toMatchObject({ variance: '3', resolution: 'carried', reason: 'Tres galones son de un cliente, en depósito' });
    await expect(t.db.execute(sql`update stock_count_lines set counted_milli = 1 where count_id = ${second.id}`)).rejects.toThrow();
  });

  it('a location with stock, or the main one, stays in use; names are unique', async () => {
    const x = await twoPlaces();
    expect((await x.call('POST', `stock-locations/${x.store}/archive`, {})).json().error.code).toBe('location_not_empty');
    expect((await x.call('POST', `stock-locations/${x.main}/archive`, {})).json().error.code).toBe('default_location');
    expect((await x.call('POST', 'stock-locations', { name: 'almacén' })).json().error.code).toBe('location_name_taken');
    const { location } = await x.ok('POST', 'stock-locations', { name: 'Furgoneta' });
    expect((await x.ok('POST', `stock-locations/${location.id}/archive`, {})).location.archived).toBe(true);
    expect((await x.call('POST', `items/${x.paint.id}/purchases`, { quantity: '1', costMinor: '100', moneyAccountId: x.ids.bank, locationId: location.id }, freshKey())).json().error.code).toBe('location_not_found');
  });

  it('a restored copy holds the same stock in the same places', async () => {
    const x = await twoPlaces();
    const { transfer } = await x.ok('POST', 'stock-transfers', { itemId: x.paint.id, fromLocationId: x.store, toLocationId: x.main, quantity: '5' }, freshKey());
    void transfer;
    await x.ok('POST', 'stock-counts', { locationId: x.main, lines: [{ itemId: x.paint.id, counted: '10' }] }, freshKey());
    const original = await x.view();
    const archive = (await request('POST', `/v1/spaces/${x.space}/export`, {}, x.cookie)).rawPayload;
    const res = await t.app.inject({ method: 'POST', url: '/v1/restore', payload: archive, headers: { cookie: `${SESSION_COOKIE}=${x.cookie}`, 'content-type': 'application/zip' } });
    expect(res.statusCode).toBe(201);
    const copy = (await request('GET', `/v1/spaces/${res.json().spaces[0].id}/stock-locations`, undefined, x.cookie)).json();
    const strip = (v: unknown) => JSON.stringify(v).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, 'id');
    expect(strip(copy)).toBe(strip(original));
  });
});
