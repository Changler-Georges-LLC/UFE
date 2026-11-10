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


/** An importer's container: three lines of goods worth RD$100,000 between them, bought on the 3rd. */
async function container() {
  const x = await trader('importa@example.com');
  const lines = [
    ['Llantas', '10', '3000000'],
    ['Baterías', '20', '3000000'],
    ['Aros', '40', '4000000'],
  ] as const;
  const purchases: { id: string; itemId: string }[] = [];
  for (const [name, quantity, cost] of lines) {
    const item = await x.item(name);
    await x.buy(item.id, quantity, cost, '2026-11-03');
    purchases.push({ id: '', itemId: item.id });
  }
  const view = await x.ok('GET', 'landed-costs');
  for (const p of purchases) p.id = view.purchases.find((v: { itemId: string; id: string }) => v.itemId === p.itemId).id;
  return { ...x, purchases };
}

const charges = (x: { ids: Record<string, string> }) => [
  { description: 'Flete marítimo', amountMinor: '1200000', moneyAccountId: x.ids.bank },
  { description: 'Aranceles DGA', amountMinor: '600000', moneyAccountId: x.ids.bank },
];

// The test clock reads 2026-11-14.
describe('US-123 freight and duty in the cost of stock', () => {
  it('AC-28.2, FR-284: RD$18,000 of charges on RD$100,000 of goods, by value, allocate exactly RD$18,000', async () => {
    const x = await container();
    const inventoryBefore = BigInt(await x.balance('inventory'));
    const { landedCost } = await x.ok('POST', 'landed-costs', { landedOn: '2026-11-06', reference: 'BL-4471', basis: 'value', purchaseIds: x.purchases.map((p) => p.id), charges: charges(x) }, freshKey());
    expect(landedCost).toMatchObject({ basis: 'value', totalChargesMinor: '1800000', reference: 'BL-4471' });
    const shares = landedCost.allocations.map((a: { allocatedMinor: string }) => BigInt(a.allocatedMinor));
    expect(shares.reduce((s: bigint, v: bigint) => s + v, 0n)).toBe(1800000n);
    expect(landedCost.allocations.map((a: { itemName: string; allocatedMinor: string }) => [a.itemName, a.allocatedMinor]).sort()).toEqual([
      ['Aros', '720000'],
      ['Baterías', '540000'],
      ['Llantas', '540000'],
    ]);
    // The goods now carry it; the money left the bank; the inventory control still balances.
    expect(BigInt(await x.balance('inventory')) - inventoryBefore).toBe(1800000n);
    expect((await x.controls()).controls.find((c: { control: string }) => c.control === 'inventory')).toMatchObject({ matches: true });
    const stock = (await x.call('GET', 'items')).json();
    expect(stock.items.find((i: { name: string }) => i.name === 'Llantas')).toMatchObject({ valueMinor: '3540000', averageCostMinor: '354000' });
    // …and so does what they cost when sold.
    const sale = await x.sell(x.purchases[0]!.itemId, '5', '2026-11-08');
    expect(sale.costOfGoodsMinor).toBe('1770000');
  });

  it('FR-284: by quantity, the centavos left over go to the largest remainders — and the sum is still exact', async () => {
    const x = await trader('cantidad@example.com');
    const ids: string[] = [];
    for (const name of ['A', 'B', 'C']) {
      const item = await x.item(`Pieza ${name}`);
      await x.buy(item.id, '1', '100000', '2026-11-03');
      ids.push(item.id);
    }
    const purchases = (await x.ok('GET', 'landed-costs')).purchases.filter((p: { itemId: string }) => ids.includes(p.itemId)).map((p: { id: string }) => p.id);
    const { landedCost } = await x.ok('POST', 'landed-costs', { landedOn: '2026-11-04', basis: 'quantity', purchaseIds: purchases, charges: [{ description: 'Flete', amountMinor: '10000', moneyAccountId: x.ids.bank }] }, freshKey());
    expect(landedCost.allocations.map((a: { allocatedMinor: string }) => a.allocatedMinor).sort()).toEqual(['3333', '3333', '3334']);
  });

  it('under FIFO the charges join the layer of the goods they brought in', async () => {
    const x = await container();
    await x.ok('POST', 'valuation/methods', { classId: null, method: 'fifo', reviewerName: 'Revisor de prueba' });
    const llantas = x.purchases[0]!;
    await x.ok('POST', 'landed-costs', { landedOn: '2026-11-06', basis: 'value', purchaseIds: [llantas.id], charges: [{ description: 'Flete', amountMinor: '500000', moneyAccountId: x.ids.bank }] }, freshKey());
    // A later, dearer batch: FIFO sells the first one first, freight included.
    await x.buy(llantas.itemId, '10', '4000000', '2026-11-07');
    expect((await x.sell(llantas.itemId, '10', '2026-11-08')).costOfGoodsMinor).toBe('3500000');
    expect((await x.controls()).controls.find((c: { control: string }) => c.control === 'inventory')).toMatchObject({ matches: true });
  });

  it('refuses charges on goods already sold, dated before the purchase, or paid from no money account', async () => {
    const x = await container();
    await x.sell(x.purchases[1]!.itemId, '1', '2026-11-05');
    const body = (over: Record<string, unknown>) => ({ landedOn: '2026-11-06', basis: 'value', purchaseIds: x.purchases.map((p) => p.id), charges: charges(x), ...over });
    expect((await x.call('POST', 'landed-costs', body({}), freshKey())).json().error).toMatchObject({ code: 'goods_already_moved', details: { purchaseId: x.purchases[1]!.id } });
    expect((await x.ok('GET', 'landed-costs')).purchases.find((p: { id: string }) => p.id === x.purchases[1]!.id).eligible).toBe(false);
    expect((await x.call('POST', 'landed-costs', body({ purchaseIds: [x.purchases[0]!.id], landedOn: '2026-11-01' }), freshKey())).json().error.code).toBe('before_purchase');
    expect(
      (await x.call('POST', 'landed-costs', body({ purchaseIds: [x.purchases[0]!.id], charges: [{ description: 'Flete', amountMinor: '100', moneyAccountId: x.ids.rent }] }), freshKey())).json().error.code,
    ).toBe('money_account_invalid');
  });

  it('INV-35: the database will not keep a landed cost whose allocation does not sum to its charges', async () => {
    const x = await container();
    const { landedCost } = await x.ok('POST', 'landed-costs', { landedOn: '2026-11-06', basis: 'value', purchaseIds: [x.purchases[0]!.id], charges: charges(x) }, freshKey());
    const [row] = (await t.db.execute(sql`select actor_user_id, entry_id from landed_costs where id = ${landedCost.id}`)).rows as { actor_user_id: string; entry_id: string }[];
    const err = await t.db
      .transaction(async (tx) => {
        await tx.execute(sql`insert into landed_costs (space_id, landed_on, basis, total_charges_minor, entry_id, actor_user_id, idempotency_key, request_hash) values (${x.space}, '2026-11-06', 'value', 500, ${row!.entry_id}, ${row!.actor_user_id}, 'raw-1', 'x')`);
      })
      .catch((e: { code?: string; cause?: { code?: string } }) => e);
    expect((err as { cause?: { code?: string }; code?: string }).cause?.code ?? (err as { code?: string }).code).toBe('UF022');
    await expect(t.db.execute(sql`update landed_cost_allocations set allocated_minor = 0 where landed_cost_id = ${landedCost.id}`)).rejects.toThrow();
  });

  it('a restored copy keeps the charges, their allocation and the goods’ cost', async () => {
    const x = await container();
    await x.ok('POST', 'landed-costs', { landedOn: '2026-11-06', basis: 'value', purchaseIds: x.purchases.map((p) => p.id), charges: charges(x) }, freshKey());
    const original = (await x.ok('GET', 'landed-costs')).landedCosts;
    const archive = (await request('POST', `/v1/spaces/${x.space}/export`, {}, x.cookie)).rawPayload;
    const res = await t.app.inject({ method: 'POST', url: '/v1/restore', payload: archive, headers: { cookie: `${SESSION_COOKIE}=${x.cookie}`, 'content-type': 'application/zip' } });
    expect(res.statusCode).toBe(201);
    const copy = (await request('GET', `/v1/spaces/${res.json().spaces[0].id}/landed-costs`, undefined, x.cookie)).json().landedCosts;
    const strip = (v: unknown) => JSON.stringify(v).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, 'id');
    const sortAlloc = (xs: { allocations: { itemName: string }[] }[]) => xs.map((l) => ({ ...l, allocations: [...l.allocations].sort((a, b) => a.itemName.localeCompare(b.itemName)) }));
    expect(strip(sortAlloc(copy))).toBe(strip(sortAlloc(original)));
  });
});
