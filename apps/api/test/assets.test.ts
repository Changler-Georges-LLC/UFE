import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { standingOf } from '../src/assets/assets.service';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { assets, assetValuations, documents, valuationEvidence } from '../src/db/schema';
import { createTestApp, TestApp } from './test-app';

const PASSWORD = 'clave-segura-2026';
const PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF');

let t: TestApp;

beforeEach(async () => {
  t = await createTestApp();
});
afterEach(async () => {
  await t.close();
});

let keys = 0;
const freshKey = () => `asset-test-${++keys}-0000`;

function request(method: 'GET' | 'POST' | 'PATCH', url: string, payload?: unknown, cookie?: string, key?: string) {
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

async function setup(email = 'rosa@example.com') {
  const cookie = await signedIn(email);
  const space: string = (await request('GET', '/v1/auth/session', undefined, cookie)).json().activeSpaceId;
  const base = `/v1/spaces/${space}/assets`;
  const add = (body: Record<string, unknown> = {}, key = freshKey()) =>
    request('POST', base, { description: 'Toyota Corolla 2018', category: 'vehicle', acquiredOn: '2023-03-15', costMinor: '95000000', ...body }, cookie, key);
  const create = async (body: Record<string, unknown> = {}) => {
    const res = await add(body);
    if (res.statusCode !== 201) throw new Error(res.body);
    return res.json().asset;
  };
  const value = (id: string, body: Record<string, unknown>, key = freshKey()) =>
    request('POST', `${base}/${id}/valuations`, { basis: 'estimate', ...body }, cookie, key);
  const list = async () => (await request('GET', base, undefined, cookie)).json();
  const get = async (id: string) => (await request('GET', `${base}/${id}`, undefined, cookie)).json().asset;
  const evidence = (assetId: string, valuationId: string, bytes: Buffer, type: string, filename = 'avaluo.pdf') =>
    t.app.inject({
      method: 'POST',
      url: `${base}/${assetId}/valuations/${valuationId}/evidence`,
      payload: bytes,
      headers: { cookie: `${SESSION_COOKIE}=${cookie}`, 'content-type': type, 'x-filename': encodeURIComponent(filename) },
    });
  return { cookie, space, base, add, create, value, list, get, evidence };
}

// The test clock reads 2026-11-14.
describe('US-031 an asset register with dated valuations', () => {
  it('FR-064: records the description, category, acquisition date and cost — and with no valuation it is unvalued, not zero', async () => {
    const s = await setup();
    const car = await s.create({ note: 'Placa A123456' });
    expect(car).toMatchObject({
      description: 'Toyota Corolla 2018',
      category: 'vehicle',
      acquiredOn: '2023-03-15',
      costMinor: '95000000',
      note: 'Placa A123456',
      standing: 'unvalued',
      current: null,
      valuations: [],
    });
    // The cost is what was paid, not what it is worth: it is not taken as a valuation.
    expect(await t.db.select().from(assetValuations)).toHaveLength(0);
  });

  it('FR-065: each valuation carries its date and basis; the latest by date is the current value', async () => {
    const s = await setup();
    const house = await s.create({
      description: 'Apartamento Naco',
      category: 'real_estate',
      acquiredOn: '2019-06-01',
      costMinor: '650000000',
      valuation: { amountMinor: '650000000', valuedOn: '2019-06-01', basis: 'purchase_document' },
    });
    expect(house).toMatchObject({ standing: 'valued', current: { amountMinor: '650000000', basis: 'purchase_document', valuedOn: '2019-06-01' } });
    await s.value(house.id, { amountMinor: '820000000', valuedOn: '2026-09-10', basis: 'appraisal', note: 'Tasación Banco Popular' });
    // An estimate recorded later but dated earlier does not displace the newer appraisal.
    const after = (await s.value(house.id, { amountMinor: '780000000', valuedOn: '2025-01-15', basis: 'estimate' })).json().asset;
    expect(after.current).toMatchObject({ amountMinor: '820000000', basis: 'appraisal', note: 'Tasación Banco Popular' });
    expect(after.valuations.map((v: { valuedOn: string }) => v.valuedOn)).toEqual(['2026-09-10', '2025-01-15', '2019-06-01']);
    // An estimate dated after it makes the asset estimated again.
    const now = (await s.value(house.id, { amountMinor: '800000000', valuedOn: '2026-11-14', basis: 'estimate' })).json().asset;
    expect(now).toMatchObject({ standing: 'estimated', current: { amountMinor: '800000000' } });
  });

  it('a valuation of zero is a real answer — worthless, said so — and different from none', async () => {
    const s = await setup();
    const phone = await s.create({ description: 'Teléfono roto', category: 'electronics' });
    const zero = (await s.value(phone.id, { amountMinor: '0' })).json().asset;
    expect(zero).toMatchObject({ standing: 'estimated', current: { amountMinor: '0' } });
  });

  it('dates make sense: acquired by today, valued between acquisition and today', async () => {
    const s = await setup();
    expect((await s.add({ acquiredOn: '2026-12-01' })).json().error.code).toBe('acquired_in_future');
    const car = await s.create();
    expect((await s.value(car.id, { amountMinor: '1', valuedOn: '2026-11-15' })).json().error.code).toBe('valuation_in_future');
    expect((await s.value(car.id, { amountMinor: '1', valuedOn: '2023-03-14' })).json().error.code).toBe('valuation_before_acquired');
    const today = (await s.value(car.id, { amountMinor: '70000000' })).json().asset;
    expect(today.current.valuedOn).toBe('2026-11-14');
    // Moving the acquisition after a valuation would contradict it.
    const edit = await request('PATCH', `${s.base}/${car.id}`, { acquiredOn: '2026-11-20' }, s.cookie);
    expect(edit.json().error.code).toBe('acquired_in_future');
    await s.value(car.id, { amountMinor: '90000000', valuedOn: '2023-04-01' });
    expect((await request('PATCH', `${s.base}/${car.id}`, { acquiredOn: '2023-05-01' }, s.cookie)).json().error.code).toBe('valuation_before_acquired');
  });

  it('an edit corrects what the asset is, never what it is worth', async () => {
    const s = await setup();
    const car = await s.create({ valuation: { amountMinor: '70000000', basis: 'estimate' } });
    const res = await request('PATCH', `${s.base}/${car.id}`, { description: 'Toyota Corolla 2019', costMinor: null, note: 'Heredado' }, s.cookie);
    expect(res.json().asset).toMatchObject({ description: 'Toyota Corolla 2019', costMinor: null, note: 'Heredado', current: { amountMinor: '70000000' } });
    expect((await request('PATCH', `${s.base}/${car.id}`, { current: '1' }, s.cookie)).statusCode).toBe(400);
  });

  it('evidence attaches to a valuation; the same file is one document', async () => {
    const s = await setup();
    const house = await s.create({ category: 'real_estate', valuation: { amountMinor: '820000000', basis: 'appraisal' } });
    const valuationId = house.current.id;
    const res = await s.evidence(house.id, valuationId, PDF, 'application/pdf', 'Tasación 2026.pdf');
    expect(res.statusCode).toBe(201);
    expect(res.json().asset.current.evidence).toEqual([expect.objectContaining({ filename: 'Tasación 2026.pdf', contentType: 'application/pdf' })]);
    expect((await s.evidence(house.id, valuationId, PDF, 'application/pdf')).statusCode).toBe(201);
    expect(await t.db.select().from(documents)).toHaveLength(1);
    expect(await t.db.select().from(valuationEvidence)).toHaveLength(1);
    // The file comes back from the space's documents.
    const doc = await request('GET', `/v1/spaces/${s.space}/documents/${res.json().asset.current.evidence[0].documentId}`, undefined, s.cookie);
    expect(doc.headers['content-type']).toBe('application/pdf');
    // Not a document type, or not this asset's valuation.
    expect((await s.evidence(house.id, valuationId, Buffer.from('<html></html>'), 'text/html')).statusCode).toBe(415);
    const other = await s.create({ description: 'Nevera', category: 'furniture' });
    expect((await s.evidence(other.id, valuationId, PDF, 'application/pdf')).json().error.code).toBe('valuation_not_found');
  });

  it('lists the register with how many are valued, estimated and unvalued', async () => {
    const s = await setup();
    await s.create({ valuation: { amountMinor: '70000000', basis: 'estimate' } });
    await s.create({ description: 'Casa', category: 'real_estate', valuation: { amountMinor: '900000000', basis: 'appraisal' } });
    await s.create({ description: 'Prestado a mi hermano', category: 'other' });
    const register = await s.list();
    expect(register.counts).toEqual({ valued: 1, estimated: 1, unvalued: 1, total: 3 });
    expect(register.assets.map((a: { description: string }) => a.description)).toEqual(['Toyota Corolla 2018', 'Casa', 'Prestado a mi hermano']);
  });

  it('is created once per key, and a valuation once per key', async () => {
    const s = await setup();
    const key = freshKey();
    const first = (await s.add({}, key)).json().asset;
    expect((await s.add({}, key)).json().asset.id).toBe(first.id);
    expect(await t.db.select().from(assets)).toHaveLength(1);
    const vkey = freshKey();
    await s.value(first.id, { amountMinor: '100' }, vkey);
    expect((await s.value(first.id, { amountMinor: '100' }, vkey)).json().asset.valuations).toHaveLength(1);
  });

  it('belongs to the space, and valuations cannot be rewritten', async () => {
    const s = await setup();
    const car = await s.create({ valuation: { amountMinor: '70000000', basis: 'estimate' } });
    const outsider = await signedIn('pedro@example.com');
    expect((await request('GET', s.base, undefined, outsider)).statusCode).toBe(403);
    const other = await setup('pedro2@example.com');
    expect((await request('GET', `/v1/spaces/${other.space}/assets/${car.id}`, undefined, other.cookie)).statusCode).toBe(404);
    const code = await t.db
      .update(assetValuations)
      .set({ amountMinor: 1n })
      .then(
        () => null,
        (e: { code?: string; cause?: { code?: string } }) => e.cause?.code ?? e.code,
      );
    expect(code).toBe('UF002');
  });

  it('standing comes from the basis of the current valuation', () => {
    expect(standingOf(null)).toBe('unvalued');
    expect(standingOf({ basis: 'estimate' })).toBe('estimated');
    expect(standingOf({ basis: 'purchase_document' })).toBe('valued');
    expect(standingOf({ basis: 'appraisal' })).toBe('valued');
  });
});
