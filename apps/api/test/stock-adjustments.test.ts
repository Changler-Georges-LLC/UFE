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
const freshKey = () => `adjust-test-${++keys}-0000`;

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
  const adjust = (itemId: string, body: Record<string, unknown>, key?: string) => post(`items/${itemId}/adjustments`, body, key);
  return { cookie, space, ids, balance, post, item, buy, sell, stock, controls, adjust };
}

type Movement = { kind: string; quantity: string; valueMinor: string; reason: string | null; note: string | null };

// The test clock reads 2026-11-14.
describe('US-048 stock adjusted with a reason', () => {
  it('AC-09.2: three units adjusted down, with a reason — quantity and value both fall, and the reason is kept', async () => {
    const b = await business();
    const arroz = await b.item();
    await b.buy(arroz.id, '10', '50000');
    const res = await b.adjust(arroz.id, { direction: 'down', quantity: '3', reason: 'damaged', note: 'Sacos mojados por la lluvia' });
    expect(res.statusCode).toBe(201);
    expect(res.json().item).toMatchObject({ onHandQuantity: '7', valueMinor: '35000', averageCostMinor: '5000' });

    // RCP-23: Dr inventory shrinkage · Cr inventory — visible, not absorbed into cost of sales.
    expect(await b.balance('inventory_shrinkage')).toBe('15000');
    expect(await b.balance('inventory')).toBe('35000');
    expect(await b.balance('cost_of_sales')).toBe('0');
    const history = (await request('GET', `/v1/spaces/${b.space}/items/${arroz.id}`, undefined, b.cookie)).json().movements as Movement[];
    expect(history[0]).toMatchObject({ kind: 'adjustment', quantity: '-3', valueMinor: '-15000', reason: 'damaged', note: 'Sacos mojados por la lluvia' });
    expect(history[1]).toMatchObject({ kind: 'purchase', reason: null });
    const entries = (await request('GET', `/v1/spaces/${b.space}/entries`, undefined, b.cookie)).json().entries as { description: string }[];
    expect(entries.map((e) => e.description)).toContain('Ajuste de inventario: Arroz Campos 10 lb');
    expect((await b.stock()).adjustments).toEqual([
      expect.objectContaining({ itemName: 'Arroz Campos 10 lb', unit: 'saco', quantity: '-3', valueMinor: '-15000', reason: 'damaged' }),
    ]);
    expect((await b.controls()).controls.every((c: { matches: boolean }) => c.matches)).toBe(true);
  });

  it('values a shortfall at weighted average, takes the last cent with the last unit, and a recount puts stock back at the average', async () => {
    const b = await business();
    const arroz = await b.item();
    await b.buy(arroz.id, '3', '10000');
    expect((await b.adjust(arroz.id, { direction: 'down', quantity: '1', reason: 'theft' })).json().item).toMatchObject({ onHandQuantity: '2', valueMinor: '6667' });
    expect((await b.adjust(arroz.id, { direction: 'up', quantity: '0.5', reason: 'count_correction' })).json().item).toMatchObject({ onHandQuantity: '2.5', valueMinor: '8334' });
    expect(await b.balance('inventory_shrinkage')).toBe('1666');
    expect((await b.adjust(arroz.id, { direction: 'down', quantity: '2.5', reason: 'expired' })).json().item).toMatchObject({ onHandQuantity: '0', valueMinor: '0' });
    expect(await b.balance('inventory')).toBe('0');
    expect(await b.balance('inventory_shrinkage')).toBe('10000');
    expect((await b.controls()).controls.every((c: { matches: boolean }) => c.matches)).toBe(true);
  });

  it('refuses an adjustment it cannot honestly value or explain, and writes nothing', async () => {
    const b = await business();
    const arroz = await b.item();
    // No stock yet: nothing to take, and no cost to put found stock back at.
    expect((await b.adjust(arroz.id, { direction: 'up', quantity: '1', reason: 'count_correction' })).json().error.code).toBe('no_cost_basis');
    await b.buy(arroz.id, '2', '10000');
    const short = await b.adjust(arroz.id, { direction: 'down', quantity: '3', reason: 'lost' });
    expect(short.statusCode).toBe(409);
    expect(short.json().error).toMatchObject({ code: 'insufficient_stock', details: { onHand: '2' } });
    expect((await b.adjust(arroz.id, { direction: 'up', quantity: '1', reason: 'theft' })).json().error.code).toBe('reason_only_removes');
    expect((await b.adjust(arroz.id, { direction: 'down', quantity: '1', reason: 'other' })).json().error.code).toBe('note_required');
    expect((await b.adjust(arroz.id, { direction: 'down', quantity: '0', reason: 'lost' })).json().error.code).toBe('quantity_invalid');
    expect((await b.adjust(arroz.id, { direction: 'down', quantity: '1', reason: 'lost', adjustedOn: '2026-11-15' })).json().error.code).toBe('date_in_future');
    // FR-097: the reason is mandatory.
    expect((await b.adjust(arroz.id, { direction: 'down', quantity: '1' })).statusCode).toBe(400);
    const service = await b.item({ name: 'Delivery', unit: 'viaje', kind: 'service' });
    expect((await b.adjust(service.id, { direction: 'down', quantity: '1', reason: 'lost' })).json().error.code).toBe('item_not_tracked');
    expect((await b.stock()).items.find((i: { id: string }) => i.id === arroz.id)).toMatchObject({ onHandQuantity: '2', valueMinor: '10000' });
    expect(await b.balance('inventory_shrinkage')).toBe('0');
  });

  it('records each adjustment once per idempotency key, and refuses the key for a different one', async () => {
    const b = await business();
    const arroz = await b.item();
    await b.buy(arroz.id, '10', '50000');
    const key = freshKey();
    const body = { direction: 'down', quantity: '1', reason: 'own_use' };
    await b.adjust(arroz.id, body, key);
    expect((await b.adjust(arroz.id, body, key)).json().item).toMatchObject({ onHandQuantity: '9' });
    expect((await b.adjust(arroz.id, { ...body, quantity: '2' }, key)).json().error.code).toBe('idempotency_key_reused');
    expect(await b.balance('inventory_shrinkage')).toBe('5000');
  });

  it('adjusts stock only in a business', async () => {
    const cookie = await signedIn('ana@example.com');
    const casa: string = (await request('POST', '/v1/spaces', { kind: 'household', name: 'Casa' }, cookie)).json().space.id;
    const res = await request('POST', `/v1/spaces/${casa}/items/00000000-0000-4000-8000-000000000000/adjustments`, { direction: 'down', quantity: '1', reason: 'lost' }, cookie, freshKey());
    expect(res.json().error.code).toBe('business_only');
  });
});
