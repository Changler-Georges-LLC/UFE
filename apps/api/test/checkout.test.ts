import { CADENCES, DISCLOSURES } from '@ufe/shared';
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

function request(method: 'GET' | 'POST', url: string, payload?: unknown, cookie?: string, headers: Record<string, string> = {}) {
  return t.app.inject({
    method,
    url,
    ...(payload === undefined ? {} : { payload: payload as object }),
    headers: { ...(cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {}), ...headers },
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
  const id: string = (await request('POST', '/v1/spaces', { kind: 'business', name: 'Colmado Doña Rosa' }, cookie)).json().space.id;
  return { cookie, id };
}

const offer = (cookie: string, id: string, cadence: string, method: string) => request('GET', `/v1/spaces/${id}/subscription/offer?cadence=${cadence}&method=${method}`, undefined, cookie);
const checkout = (cookie: string, id: string, offerId: string, acknowledged: string[], headers: Record<string, string> = {}) =>
  request('POST', `/v1/spaces/${id}/subscription/checkout`, { offerId, acknowledged }, cookie, headers);

// The test clock reads 2026-11-14.
describe('US-075 the price, the cadences, the renewal and the way out — before paying', () => {
  it('FR-152: an offer states the price, every cadence, the renewal terms and the cancellation path', async () => {
    const b = await business();
    const res = await offer(b.cookie, b.id, 'mensual', 'card');
    expect(res.statusCode).toBe(200);
    const o = res.json().offer;
    expect(o).toMatchObject({
      plan: 'negocio',
      cadence: 'mensual',
      method: 'card',
      currency: 'DOP',
      amountMinor: '99000',
      placeholder: true,
      periodMonths: 1,
      renewal: { automatic: true, every: 'mensual', until: 'cancelled' },
      cancellation: { selfService: true, path: '/ajustes#plan', takesEffect: 'period_end', dataKept: true },
      disclosures: [...DISCLOSURES],
      expiresAt: '2026-11-14T15:30:00.000Z',
    });
    expect(o.cadences.map((c: { cadence: string }) => c.cadence)).toEqual([...CADENCES]);
    expect(o.cadences[0]).toEqual({ cadence: 'quincenal', amountMinor: '50000', methods: ['card'] });
    expect(o.cadences[1].methods).toEqual(['card', 'transfer']);
  });

  it('AC-14.1: with any one of price, cadences, renewal terms or cancellation not acknowledged, the purchase cannot complete', async () => {
    const b = await business();
    const o = (await offer(b.cookie, b.id, 'anual', 'transfer')).json().offer;
    for (const left of DISCLOSURES) {
      const res = await checkout(b.cookie, b.id, o.id, DISCLOSURES.filter((d) => d !== left));
      expect(res.statusCode, left).toBe(422);
      expect(res.json().error).toMatchObject({ code: 'disclosure_missing', details: { missing: [left] } });
    }
    expect((await checkout(b.cookie, b.id, o.id, [])).json().error.details.missing).toEqual([...DISCLOSURES]);
    expect(Number(((await t.db.execute(sql`select count(*) as n from subscriptions`)).rows[0] as { n: string }).n)).toBe(0);

    // All four: it completes — and records what was agreed, and that it was.
    const done = await checkout(b.cookie, b.id, o.id, [...DISCLOSURES], { 'x-request-id': 'checkout-0000-test' });
    expect(done.statusCode).toBe(201);
    expect(done.json().subscription).toMatchObject({ plan: 'negocio', cadence: 'anual', method: 'transfer', amountMinor: '990000', status: 'awaiting_payment', catalogueVersion: 1, acknowledged: [...DISCLOSURES], paymentConnected: false });
    const consent = ((await t.db.execute(sql`select consent from subscriptions`)).rows[0] as { consent: { requestId: string; at: string } }).consent;
    expect(consent).toMatchObject({ requestId: 'checkout-0000-test', at: '2026-11-14T15:00:00.000Z' });
    // One subscription per space.
    const second = (await offer(b.cookie, b.id, 'mensual', 'card')).json().offer;
    expect((await checkout(b.cookie, b.id, second.id, [...DISCLOSURES])).json().error.code).toBe('subscription_exists');
  });

  it('AC-14.2, FR-151: fortnightly with anything but a card is refused, with the reason — at the offer, and in the database', async () => {
    const b = await business();
    const res = await offer(b.cookie, b.id, 'quincenal', 'transfer');
    expect(res.statusCode).toBe(422);
    expect(res.json().error).toMatchObject({ code: 'cadence_card_only', details: { cadence: 'quincenal', allowed: ['card'] } });
    expect(res.json().error.message).toMatch(/card only/);
    expect((await offer(b.cookie, b.id, 'quincenal', 'card')).statusCode).toBe(200);
    // Even written by hand, the database refuses it.
    const o = (await offer(b.cookie, b.id, 'quincenal', 'card')).json().offer;
    await expect(
      t.db.execute(sql`insert into subscriptions (space_id, offer_id, plan, cadence, method, catalogue_version, amount_minor, currency, status, consent, created_at)
                       values (${b.id}, ${o.id}, 'negocio', 'quincenal', 'transfer', 1, 50000, 'DOP', 'awaiting_payment', '{}'::jsonb, now())`),
    ).rejects.toThrow();
  });

  it('an offer is good for half an hour, only for its space, and only its owner may buy', async () => {
    const b = await business();
    const o = (await offer(b.cookie, b.id, 'mensual', 'card')).json().offer;
    const pedro = await signedIn('pedro@example.com');
    expect((await offer(pedro, b.id, 'mensual', 'card')).statusCode).toBe(403);
    expect((await checkout(pedro, b.id, o.id, [...DISCLOSURES])).statusCode).toBe(403);
    t.clock.advance(31 * 60_000);
    expect((await checkout(b.cookie, b.id, o.id, [...DISCLOSURES])).json().error.code).toBe('offer_expired');
  });

  it('nothing is charged and nothing changes until a payment exists: the trial and its data are as they were', async () => {
    const b = await business();
    const o = (await offer(b.cookie, b.id, 'mensual', 'card')).json().offer;
    await checkout(b.cookie, b.id, o.id, [...DISCLOSURES]);
    expect((await request('GET', `/v1/spaces/${b.id}/subscription`, undefined, b.cookie)).json().subscription).toMatchObject({ status: 'awaiting_payment', paymentConnected: false });
    expect((await request('GET', `/v1/spaces/${b.id}/plan`, undefined, b.cookie)).json().plan).toMatchObject({ status: 'trial', plan: 'negocio' });
  });
});
