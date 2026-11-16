import { DISCLOSURES } from '@ufe/shared';
import { sql } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { FakePaymentProvider, PaymentProvider } from '../src/commercial/payment-provider';
import { prorate, schedule } from '../src/commercial/schedule';
import { createTestApp, TestApp } from './test-app';

const PASSWORD = 'clave-segura-2026';
const TOKEN = 'internal-test-token-0123456789';
const DAY = 86_400_000;

let t: TestApp;
afterEach(async () => {
  await t?.close();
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
const again = async (email: string) => (await request('POST', '/v1/auth/session', { email, password: PASSWORD })).cookies.find((c) => c.name === SESSION_COOKIE)!.value;

/** A business that has ordered Negocio at `cadence`, by `method`. */
async function ordered(cadence = 'quincenal', method = 'card', env: Record<string, string> = {}) {
  t = await createTestApp({ INTERNAL_TOKEN: TOKEN, ...env });
  const email = 'dona@example.com';
  const cookie = await signedIn(email);
  const id: string = (await request('POST', '/v1/spaces', { kind: 'business', name: 'Colmado Doña Rosa' }, cookie)).json().space.id;
  const offer = (await request('GET', `/v1/spaces/${id}/subscription/offer?cadence=${cadence}&method=${method}`, undefined, cookie)).json().offer;
  const done = await request('POST', `/v1/spaces/${id}/subscription/checkout`, { offerId: offer.id, acknowledged: [...DISCLOSURES] }, cookie);
  if (done.statusCode !== 201) throw new Error(done.body);
  return { cookie, id, email };
}
const run = async () => (await request('POST', '/v1/internal/reminders/run', undefined, undefined, { 'x-internal-token': TOKEN })).json();
const fake = () => t.app.get(PaymentProvider) as FakePaymentProvider;

describe('US-076 the schedule: charges on the days the money arrives', () => {
  it('a fortnight on Dominican pay days: a short first period pays for its days, then every 15th and month end', () => {
    const s = schedule('quincenal', 50000n, '2026-11-28', 5, 'payday');
    expect(s.map((c) => [c.dueOn, c.periodEnd, c.amountMinor, c.prorated])).toEqual([
      ['2026-11-28', '2026-11-30', 6667n, true],
      ['2026-11-30', '2026-12-15', 50000n, false],
      ['2026-12-15', '2026-12-31', 50000n, false],
      ['2026-12-31', '2027-01-15', 50000n, false],
      ['2027-01-15', '2027-01-31', 50000n, false],
    ]);
    // February ends on the 28th, so its second charge does too.
    expect(schedule('quincenal', 50000n, '2027-02-15', 2, 'payday').map((c) => c.dueOn)).toEqual(['2027-02-15', '2027-02-28']);
  });

  it('or on the 1st and the 16th; and starting on a charge day is a whole period', () => {
    expect(schedule('quincenal', 50000n, '2026-11-28', 3, 'start').map((c) => [c.dueOn, c.amountMinor])).toEqual([
      ['2026-11-28', 10000n],
      ['2026-12-01', 50000n],
      ['2026-12-16', 50000n],
    ]);
    expect(schedule('quincenal', 50000n, '2026-12-16', 1, 'start')[0]).toMatchObject({ amountMinor: 50000n, prorated: false, periodEnd: '2027-01-01' });
  });

  it('other cadences charge on the day they started, held to month end', () => {
    expect(schedule('mensual', 99000n, '2027-01-31', 3).map((c) => c.dueOn)).toEqual(['2027-01-31', '2027-02-28', '2027-03-31']);
    expect(schedule('trimestral', 279000n, '2026-11-28', 2).map((c) => c.dueOn)).toEqual(['2026-11-28', '2027-02-28']);
    expect(prorate(50000n, 1, 15)).toBe(3333n);
    expect(prorate(1n, 1, 16)).toBe(1n);
  });
});

// The test clock reads 2026-11-14 15:00Z (11:00 in Santo Domingo); a new space's trial ends 2026-11-28.
describe('US-076 paying fortnightly by card', () => {
  it('shows the schedule before the card; charges each period once, on its day — however often the run runs', async () => {
    const b = await ordered();
    const preview = (await request('GET', `/v1/spaces/${b.id}/subscription/schedule?anchor=payday`, undefined, b.cookie)).json();
    expect(preview.startsOn).toBe('2026-11-28');
    expect(preview.charges.map((c: { dueOn: string; amountMinor: string }) => [c.dueOn, c.amountMinor])).toEqual([
      ['2026-11-28', '6667'],
      ['2026-11-30', '50000'],
      ['2026-12-15', '50000'],
      ['2026-12-31', '50000'],
    ]);
    const attached = await request('POST', `/v1/spaces/${b.id}/subscription/payment-method`, { token: 'fake_ok_4242', anchor: 'payday' }, b.cookie);
    expect(attached.statusCode, attached.body).toBe(200);
    expect(attached.json()).toMatchObject({ startsOn: '2026-11-28', card: { brand: 'Prueba', last4: '4242' } });
    // Still in the trial: nothing is charged yet.
    expect((await run()).charges).toBe(0);
    expect(fake().charges).toHaveLength(0);

    t.clock.advance(14 * DAY); // 2026-11-28, the trial's last instant
    expect((await run()).charges).toBe(1);
    expect((await run()).charges).toBe(0);
    expect(fake().charges.map((c) => c.amountMinor)).toEqual([6667n]);
    const cookie = await again(b.email);
    expect((await request('GET', `/v1/spaces/${b.id}/plan`, undefined, cookie)).json().plan).toMatchObject({ plan: 'negocio', status: 'active', paidThrough: '2026-11-30' });

    t.clock.advance(1 * DAY); // the 29th: nothing due
    expect((await run()).charges).toBe(0);
    t.clock.advance(1 * DAY); // the 30th: month end
    expect((await run()).charges).toBe(1);
    t.clock.advance(15 * DAY); // 15 December
    await run();
    await run();
    const history = (await request('GET', `/v1/spaces/${b.id}/subscription/charges`, undefined, await again(b.email))).json().charges;
    expect(history.map((c: { dueOn: string; amountMinor: string; status: string }) => [c.dueOn, c.amountMinor, c.status])).toEqual([
      ['2026-11-28', '6667', 'succeeded'],
      ['2026-11-30', '50000', 'succeeded'],
      ['2026-12-15', '50000', 'succeeded'],
    ]);
    // Every charge landed on a charge day, once.
    expect(fake().charges).toHaveLength(3);
    expect(Number(((await t.db.execute(sql`select count(distinct idempotency_key) as n from charges`)).rows[0] as { n: string }).n)).toBe(3);
  });

  it('after the trial, the first period starts — and is charged — the day the card is added', async () => {
    const b = await ordered('quincenal', 'card');
    t.clock.advance(18 * DAY); // 2026-12-02
    const cookie = await again(b.email);
    const attached = (await request('POST', `/v1/spaces/${b.id}/subscription/payment-method`, { token: 'fake_ok_1111', anchor: 'start' }, cookie)).json();
    expect(attached.startsOn).toBe('2026-12-02');
    expect(attached.charges[0]).toMatchObject({ dueOn: '2026-12-02', periodEnd: '2026-12-16', prorated: true });
    expect(fake().charges).toHaveLength(1);
    expect((await request('GET', `/v1/spaces/${b.id}/plan`, undefined, cookie)).json().plan).toMatchObject({ status: 'active', paidThrough: '2026-12-16' });
  });

  it('a declined charge is recorded once and the subscription is past due; nothing is charged twice', async () => {
    const b = await ordered();
    await request('POST', `/v1/spaces/${b.id}/subscription/payment-method`, { token: 'fake_decline_0002' }, b.cookie);
    t.clock.advance(14 * DAY);
    await run();
    await run();
    expect(fake().charges).toHaveLength(1);
    const history = (await request('GET', `/v1/spaces/${b.id}/subscription/charges`, undefined, await again(b.email))).json().charges;
    expect(history).toEqual([expect.objectContaining({ status: 'failed', failureReason: 'card_declined' })]);
    expect(((await t.db.execute(sql`select status from subscriptions`)).rows[0] as { status: string }).status).toBe('past_due');
  });

  it('refuses what cannot be charged: a refused card, a transfer order, and no provider at all', async () => {
    const b = await ordered('mensual', 'card');
    expect((await request('POST', `/v1/spaces/${b.id}/subscription/payment-method`, { token: '4242424242424242' }, b.cookie)).json().error.code).toBe('card_rejected');
    await t.close();

    const tr = await ordered('mensual', 'transfer');
    expect((await request('POST', `/v1/spaces/${tr.id}/subscription/payment-method`, { token: 'fake_ok_4242' }, tr.cookie)).json().error.code).toBe('not_card');
    await t.close();

    const none = await ordered('quincenal', 'card', { PAYMENT_PROVIDER: 'none' });
    expect((await request('GET', '/v1/billing/provider', undefined, none.cookie)).json()).toEqual({ provider: 'none', testMode: false, connected: false });
    const res = await request('POST', `/v1/spaces/${none.id}/subscription/payment-method`, { token: 'fake_ok_4242' }, none.cookie);
    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe('payments_unavailable');
  });
});

describe('US-077 cancelling yourself', () => {
  it('AC-14.6, FR-158: shown first, then done — the plan lasts to the end of what was paid, then every record stays readable', async () => {
    const b = await ordered();
    await request('POST', `/v1/spaces/${b.id}/subscription/payment-method`, { token: 'fake_ok_4242', anchor: 'payday' }, b.cookie);
    t.clock.advance(14 * DAY); // 2026-11-28: the prorated first period is charged, paid through the 30th
    await run();
    let cookie = await again(b.email);
    const accounts = (await request('GET', `/v1/spaces/${b.id}/accounts`, undefined, cookie)).json().accounts as { id: string; templateKey: string | null }[];
    const cash = accounts.find((a) => a.templateKey === 'cash_register')!.id;
    const sale = (day: string) =>
      request('POST', `/v1/spaces/${b.id}/sales`, { kind: 'cash', moneyAccountId: cash, soldOn: day, lines: [{ description: 'Arroz', quantity: '1', unitPriceMinor: '8000' }] }, cookie, { 'idempotency-key': `cancel-${day}` });
    expect((await sale('2026-11-28')).statusCode).toBe(201);

    // What it will do, before it is done.
    expect((await request('GET', `/v1/spaces/${b.id}/subscription/cancellation`, undefined, cookie)).json().cancellation).toEqual({ effectiveOn: '2026-11-30', immediate: false, dataKept: true, chargesStop: true });
    expect((await request('POST', `/v1/spaces/${b.id}/subscription/cancel`, {}, cookie)).json()).toEqual({ effectiveOn: '2026-11-30' });
    expect((await request('GET', `/v1/spaces/${b.id}/subscription`, undefined, cookie)).json().subscription).toMatchObject({ status: 'active', cancelAt: '2026-11-30' });
    // Until then, everything works as paid.
    t.clock.advance(1 * DAY);
    cookie = await again(b.email);
    expect((await request('GET', `/v1/spaces/${b.id}/plan`, undefined, cookie)).json().plan).toMatchObject({ plan: 'negocio', status: 'active' });

    t.clock.advance(1 * DAY); // the 30th: would have been a charge day
    expect((await run()).charges).toBe(0);
    expect(fake().charges).toHaveLength(1);
    cookie = await again(b.email);
    expect((await request('GET', `/v1/spaces/${b.id}/subscription`, undefined, cookie)).json().subscription).toMatchObject({ status: 'ended' });
    expect((await request('GET', `/v1/spaces/${b.id}/plan`, undefined, cookie)).json().plan).toMatchObject({ plan: 'gratis', status: 'free' });
    // Every record is still there to read and to take away; only new gated records are refused.
    expect((await request('GET', `/v1/spaces/${b.id}/sales`, undefined, cookie)).json().sales).toHaveLength(1);
    expect((await request('POST', `/v1/spaces/${b.id}/export`, {}, cookie)).statusCode).toBe(200);
    expect((await sale('2026-11-30')).statusCode).toBe(402);
    // Later runs charge nothing, ever.
    t.clock.advance(31 * DAY);
    await run();
    expect(fake().charges).toHaveLength(1);
  });

  it('changing your mind before the date keeps the plan, charged as before', async () => {
    const b = await ordered();
    await request('POST', `/v1/spaces/${b.id}/subscription/payment-method`, { token: 'fake_ok_4242', anchor: 'payday' }, b.cookie);
    t.clock.advance(14 * DAY);
    await run();
    const cookie = await again(b.email);
    await request('POST', `/v1/spaces/${b.id}/subscription/cancel`, {}, cookie);
    expect((await request('POST', `/v1/spaces/${b.id}/subscription/resume`, {}, cookie)).statusCode).toBe(204);
    expect((await request('GET', `/v1/spaces/${b.id}/subscription`, undefined, cookie)).json().subscription.cancelAt).toBeNull();
    t.clock.advance(2 * DAY);
    expect((await run()).charges).toBe(1);
    expect(fake().charges).toHaveLength(2);
  });

  it('an order never paid is cancelled at once; only the owner cancels', async () => {
    const b = await ordered('mensual', 'card');
    const pedro = await signedIn('pedro@example.com');
    expect((await request('POST', `/v1/spaces/${b.id}/subscription/cancel`, {}, pedro)).statusCode).toBe(403);
    expect((await request('GET', `/v1/spaces/${b.id}/subscription/cancellation`, undefined, b.cookie)).json().cancellation).toMatchObject({ effectiveOn: '2026-11-14', immediate: true });
    await request('POST', `/v1/spaces/${b.id}/subscription/cancel`, {}, b.cookie);
    expect((await request('GET', `/v1/spaces/${b.id}/subscription`, undefined, b.cookie)).json().subscription).toMatchObject({ status: 'cancelled', cancelAt: '2026-11-14' });
    // The trial is untouched, and a new order can be placed.
    expect((await request('GET', `/v1/spaces/${b.id}/plan`, undefined, b.cookie)).json().plan.status).toBe('trial');
    expect((await request('POST', `/v1/spaces/${b.id}/subscription/cancel`, {}, b.cookie)).json().error.code).toBe('no_subscription');
  });
});
