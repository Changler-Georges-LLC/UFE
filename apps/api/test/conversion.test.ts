import { DISCLOSURES } from '@ufe/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { createTestApp, TestApp } from './test-app';

const PASSWORD = 'clave-segura-2026';
const TOKEN = 'internal-test-token-0123456789';
const DAY = 86_400_000;

let t: TestApp;

beforeEach(async () => {
  t = await createTestApp({ INTERNAL_TOKEN: TOKEN });
});
afterEach(async () => {
  await t.close();
});

let keys = 0;
const freshKey = () => `conversion-test-${++keys}-0000`;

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
const again = async (email: string) => (await request('POST', '/v1/auth/session', { email, password: PASSWORD })).cookies.find((c) => c.name === SESSION_COOKIE)!.value;
const internal = { 'x-internal-token': TOKEN };

/** Someone with a business, who has recorded something in it (activated). */
async function owner(email: string) {
  const cookie = await signedIn(email);
  const id: string = (await request('POST', '/v1/spaces', { kind: 'business', name: `Colmado de ${email}` }, cookie)).json().space.id;
  const accounts = (await request('GET', `/v1/spaces/${id}/accounts`, undefined, cookie)).json().accounts as { id: string; templateKey: string | null }[];
  const ids = Object.fromEntries(accounts.filter((a) => a.templateKey).map((a) => [a.templateKey, a.id])) as Record<string, string>;
  await request('POST', `/v1/spaces/${id}/entries`, { date: '2026-11-14', description: 'Hielo', lines: [{ accountId: ids.other_expense, direction: 'debit', amountMinor: '500' }, { accountId: ids.cash_register, direction: 'credit', amountMinor: '500' }] }, cookie, { 'idempotency-key': freshKey() });
  return { email, id, ids };
}

// The test clock reads 2026-11-14: everyone here signs up in the 2026-11 cohort.
describe('US-080 which cadence and which paywall convert — measured per cohort', () => {
  it('FR-159: price page seen, paywall met, cadence looked at and chosen, first payment — counted per signup cohort', async () => {
    const ana = await owner('ana@example.com');
    const beto = await owner('beto@example.com');
    await signedIn('carla@example.com'); // signs up, records nothing: not activated
    for (const who of [ana, beto]) expect((await request('POST', '/v1/commercial/events', { kind: 'price_page_view' }, await again(who.email))).statusCode).toBe(204);

    t.clock.advance(15 * DAY); // trials over
    for (const who of [ana, beto]) {
      const res = await request('POST', `/v1/spaces/${who.id}/sales`, { kind: 'cash', moneyAccountId: who.ids.cash_register, soldOn: '2026-11-29', lines: [{ description: 'Arroz', quantity: '1', unitPriceMinor: '8000' }] }, await again(who.email), { 'idempotency-key': freshKey() });
      expect(res.statusCode).toBe(402);
    }
    // Ana chooses fortnightly by card and pays; Beto only looks at monthly by transfer.
    const anaCookie = await again(ana.email);
    const offer = (await request('GET', `/v1/spaces/${ana.id}/subscription/offer?cadence=quincenal&method=card`, undefined, anaCookie)).json().offer;
    await request('POST', `/v1/spaces/${ana.id}/subscription/checkout`, { offerId: offer.id, acknowledged: [...DISCLOSURES] }, anaCookie);
    expect((await request('POST', `/v1/spaces/${ana.id}/subscription/payment-method`, { token: 'fake_ok_4242' }, anaCookie)).statusCode).toBe(200);
    await request('GET', `/v1/spaces/${beto.id}/subscription/offer?cadence=mensual&method=transfer`, undefined, await again(beto.email));

    const report = (await request('GET', '/v1/internal/commercial/conversion', undefined, undefined, internal)).json();
    expect(report.gate).toEqual({ threshold: 0.08, minActivated: 100, windowDays: 60 });
    expect(report.cohorts).toEqual([
      {
        cohort: '2026-11',
        startsOn: '2026-11-01',
        measuredThrough: '2027-01-29',
        users: 3,
        activated: 2,
        priceViewers: 2,
        paywallUsers: 2,
        paywallByCapability: { business: 2 },
        offersByCadence: { mensual: 1, quincenal: 1 },
        checkoutsByCadence: { quincenal: 1 },
        converted: 1,
        convertedByCadence: { quincenal: 1 },
        conversionRate: 0.5,
        void: false,
        voidedBy: [],
        rerunRequired: false,
        placeholderPrices: true,
        gate: { measurable: false, passes: null, reasons: ['too_small', 'window_open', 'placeholder_prices'] },
      },
    ]);
  });

  it('FR-160: a promotion during a cohort’s window voids it and asks for a re-run; one outside it does not', async () => {
    await owner('ana@example.com');
    const promo = (name: string, startsOn: string, endsOn: string) => request('POST', '/v1/internal/commercial/promotions', { name, startsOn, endsOn }, undefined, internal);
    expect((await promo('Verano 2027', '2027-06-01', '2027-06-30')).statusCode).toBe(201);
    let cohort = (await request('GET', '/v1/internal/commercial/conversion', undefined, undefined, internal)).json().cohorts[0];
    expect(cohort).toMatchObject({ void: false, rerunRequired: false });
    // Running in January, inside November's 60-day window.
    await promo('Año nuevo', '2027-01-02', '2027-01-10');
    cohort = (await request('GET', '/v1/internal/commercial/conversion', undefined, undefined, internal)).json().cohorts[0];
    expect(cohort).toMatchObject({ void: true, voidedBy: ['Año nuevo'], rerunRequired: true });
    expect(cohort.gate.reasons).toContain('promotion');
    expect((await promo('Al revés', '2027-02-10', '2027-02-01')).statusCode).toBe(400);
  });

  it('only the price-page view comes from a browser; the report and promotions are internal', async () => {
    const cookie = await signedIn('ana@example.com');
    expect((await request('POST', '/v1/commercial/events', { kind: 'conversion' }, cookie)).statusCode).toBe(400);
    expect((await request('POST', '/v1/commercial/events', { kind: 'price_page_view' })).statusCode).toBe(401);
    expect((await request('GET', '/v1/internal/commercial/conversion')).statusCode).toBe(401);
    expect((await request('POST', '/v1/internal/commercial/promotions', { name: 'x', startsOn: '2027-01-01', endsOn: '2027-01-02' }, cookie)).statusCode).toBe(401);
  });
});
