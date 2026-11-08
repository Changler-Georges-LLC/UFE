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
const freshKey = () => `hogar-test-${++keys}-0000`;

function request(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown, cookie?: string, headers: Record<string, string> = {}) {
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
const me = async (cookie: string) => (await request('GET', '/v1/auth/session', undefined, cookie)).json().user.id as string;

async function invite(casa: string, owner: string, email: string): Promise<string> {
  await request('POST', `/v1/spaces/${casa}/invitations`, { email, role: 'contributor' }, owner);
  const job = [...t.mail.jobs].reverse().find((j) => j.kind === 'space-invitation' && j.to === email);
  if (job?.kind !== 'space-invitation') throw new Error('no invitation');
  return new URL(job.acceptUrl).searchParams.get('token')!;
}

/** Ana's household, with Luis in it, a bill they share, and a private wallet of Luis's. */
async function household() {
  const ana = await signedIn('ana@example.com');
  const casa: string = (await request('POST', '/v1/spaces', { kind: 'household', name: 'Casa Pérez' }, ana)).json().space.id;
  const luis = await signedIn('luis@example.com');
  expect((await request('POST', '/v1/invitations/accept', { token: await invite(casa, ana, 'luis@example.com') }, luis)).statusCode).toBe(200);
  const accounts = (await request('GET', `/v1/spaces/${casa}/accounts`, undefined, ana)).json().accounts as { id: string; templateKey: string | null }[];
  const ids = Object.fromEntries(accounts.filter((a) => a.templateKey).map((a) => [a.templateKey, a.id])) as Record<string, string>;
  const wallet: string = (await request('POST', `/v1/spaces/${casa}/accounts`, { kind: 'cash', name: 'Cartera de Luis', openingBalanceMinor: '200000', openingDate: '2026-11-01' }, luis, { 'idempotency-key': freshKey() })).json().account.id;
  const bill: string = (await request('POST', `/v1/spaces/${casa}/obligations`, { kind: 'recurring_bill', payee: 'EDESUR', amountMinor: '300000', cadence: 'monthly', dayOfMonth: 20, startsOn: '2026-11-20', categoryAccountId: ids.utilities }, ana, { 'idempotency-key': freshKey() })).json().obligation.id;
  return { ana, luis, casa, ids, wallet, bill, anaId: await me(ana), luisId: await me(luis) };
}

// The test clock reads 2026-11-14; a new household's Hogar trial ends 2026-11-28.
describe('US-079 Hogar: coordinating shared money is its own plan', () => {
  it('during the trial, Hogar unlocks members and shared money — and offers its own price', async () => {
    const h = await household();
    expect((await request('GET', `/v1/spaces/${h.casa}/plan`, undefined, h.ana)).json().plan).toMatchObject({ plan: 'hogar', status: 'trial', capabilities: expect.arrayContaining(['members', 'household', 'dependents']) });
    expect((await request('PUT', `/v1/spaces/${h.casa}/obligations/${h.bill}/shares`, { shares: [{ memberUserId: h.anaId, shareBps: 5000 }, { memberUserId: h.luisId, shareBps: 5000 }] }, h.ana)).statusCode).toBe(200);
    expect((await request('POST', `/v1/spaces/${h.casa}/member-advances`, { categoryAccountId: h.ids.utilities, amountMinor: '50000', description: 'Gas' }, h.luis, { 'idempotency-key': freshKey() })).statusCode).toBe(201);
    const offer = (await request('GET', `/v1/spaces/${h.casa}/subscription/offer?cadence=mensual&method=transfer`, undefined, h.ana)).json().offer;
    expect(offer).toMatchObject({ plan: 'hogar', amountMinor: '49000' });
    // A member is not the owner: only Ana decides what the household pays.
    expect((await request('GET', `/v1/spaces/${h.casa}/subscription/offer?cadence=mensual&method=card`, undefined, h.luis)).statusCode).toBe(403);
  });

  it('AC-14.3: on Gratis, coordination stops — inviting, accepting an old invitation, sharing a bill, advances — while everything recorded stays readable', async () => {
    const h = await household();
    await request('PUT', `/v1/spaces/${h.casa}/obligations/${h.bill}/shares`, { shares: [{ memberUserId: h.anaId, shareBps: 5000 }, { memberUserId: h.luisId, shareBps: 5000 }] }, h.ana);
    const pending = await invite(h.casa, h.ana, 'pedro@example.com');
    await signedIn('pedro@example.com');
    t.clock.advance(15 * DAY);
    const ana = await again('ana@example.com');
    const luis = await again('luis@example.com');

    const refused = [
      await request('POST', `/v1/spaces/${h.casa}/invitations`, { email: 'rosa@example.com', role: 'viewer' }, ana),
      await request('POST', '/v1/invitations/accept', { token: pending }, await again('pedro@example.com')),
      await request('PUT', `/v1/spaces/${h.casa}/obligations/${h.bill}/shares`, { shares: [{ memberUserId: h.anaId, shareBps: 10000 }] }, ana),
      await request('POST', `/v1/spaces/${h.casa}/member-advances`, { categoryAccountId: h.ids.utilities, amountMinor: '1000', description: 'Gas' }, luis, { 'idempotency-key': freshKey() }),
    ];
    expect(refused.map((r) => [r.statusCode, r.json().error.code, r.json().error.details?.plan])).toEqual(Array(4).fill([402, 'plan_required', 'hogar']));
    // What was agreed and recorded is all still there to read.
    expect((await request('GET', `/v1/spaces/${h.casa}/obligations/${h.bill}`, undefined, ana)).statusCode).toBe(200);
    expect((await request('GET', `/v1/spaces/${h.casa}/member-shares`, undefined, ana)).statusCode).toBe(200);
    // Leaving and removing are never behind a plan: the way out is always open.
    expect((await request('POST', `/v1/spaces/${h.casa}/leave`, {}, luis)).statusCode).toBe(204);
  });

  it('FR-164: no plan, at any price, opens another person’s private account — not the trial, not a paid Hogar', async () => {
    const h = await household();
    const look = async (cookie: string) => (await request('GET', `/v1/spaces/${h.casa}/accounts/${h.wallet}/lines`, undefined, cookie)).statusCode;
    expect(await look(h.ana)).toBe(404);
    expect(await look(h.luis)).toBe(200);
    // Ana pays for Hogar, by card, and the period is paid.
    const offer = (await request('GET', `/v1/spaces/${h.casa}/subscription/offer?cadence=mensual&method=card`, undefined, h.ana)).json().offer;
    await request('POST', `/v1/spaces/${h.casa}/subscription/checkout`, { offerId: offer.id, acknowledged: [...DISCLOSURES] }, h.ana);
    await request('POST', `/v1/spaces/${h.casa}/subscription/payment-method`, { token: 'fake_ok_4242' }, h.ana);
    t.clock.advance(15 * DAY);
    await request('POST', '/v1/internal/reminders/run', undefined, undefined, { 'x-internal-token': TOKEN });
    const ana = await again('ana@example.com');
    expect((await request('GET', `/v1/spaces/${h.casa}/plan`, undefined, ana)).json().plan).toMatchObject({ plan: 'hogar', status: 'active' });
    expect(await look(ana)).toBe(404);
    const listed = (await request('GET', `/v1/spaces/${h.casa}/accounts`, undefined, ana)).json().accounts as { id: string }[];
    expect(listed.map((a) => a.id)).not.toContain(h.wallet);
    // Nothing in any plan names private accounts as something it unlocks.
    const catalogue = (await request('GET', '/v1/plans')).json().catalogue;
    expect(JSON.stringify(catalogue.plans)).not.toMatch(/private|privad/i);
  });
});
