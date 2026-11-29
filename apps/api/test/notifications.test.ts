import { DISCLOSURES } from '@ufe/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { NotificationsService } from '../src/notifications/notifications.service';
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
const freshKey = () => `notify-test-${++keys}-0000`;

function request(method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown, cookie?: string, headers: Record<string, string> = {}) {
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
const run = () => request('POST', '/v1/internal/reminders/run', undefined, undefined, { 'x-internal-token': TOKEN });
type N = { id: string; kind: string; href: string; details: Record<string, string>; read: boolean; space: { id: string; kind: string } | null };
const list = async (cookie: string) => (await request('GET', '/v1/me/notifications', undefined, cookie)).json() as { notifications: N[]; unread: number };

/** Ana, with a bill due tomorrow in her personal space and a business of her own. */
async function ana() {
  const cookie = await signedIn('ana@example.com');
  const personal: string = (await request('GET', '/v1/spaces', undefined, cookie)).json().spaces[0].id;
  const bill = (await request('POST', `/v1/spaces/${personal}/obligations`, { kind: 'recurring_bill', payee: 'EDESUR', amountMinor: '250000', cadence: 'monthly', dayOfMonth: 15, startsOn: '2026-11-15' }, cookie, { 'idempotency-key': freshKey() })).json().obligation.id as string;
  const business: string = (await request('POST', '/v1/spaces', { kind: 'business', name: 'Colmado Ana' }, cookie)).json().space.id;
  return { cookie, personal, business, bill };
}

// The test clock reads 2026-11-14.
describe('US-083 one notification centre across every space', () => {
  it('FR-170: from an event, it says what changed and what it asks, and points at the object', async () => {
    const a = await ana();
    await run();
    const { notifications, unread } = await list(a.cookie);
    expect(unread).toBe(1);
    expect(notifications[0]).toMatchObject({
      kind: 'obligation_due',
      href: `/compromisos#ob-${a.bill}`,
      details: { label: 'EDESUR', date: '2026-11-15', when: 'soon', amountMinor: '250000', currency: 'DOP' },
      read: false,
      space: { id: a.personal, kind: 'personal' },
    });
  });

  it('AC-15.5, FR-172: a retried delivery leaves one notification, not two — the run, and delivery itself', async () => {
    const a = await ana();
    await run();
    await run();
    expect((await list(a.cookie)).notifications.filter((n) => n.kind === 'obligation_due')).toHaveLength(1);
    // The same event again is nothing.
    const service = t.app.get(NotificationsService);
    const userId: string = (await request('GET', '/v1/auth/session', undefined, a.cookie)).json().user.id;
    const event = { userId, eventKey: 'retry:test', kind: 'trial_ending' as const, spaceId: a.business, href: '/ajustes#plan', details: { plan: 'negocio', date: '2026-11-28' } };
    expect(await service.notify(event)).toBe(true);
    expect(await service.notify(event)).toBe(false);
    // A new turn for the same item (due today, then lapsed) is a new event.
    t.clock.advance(1 * DAY);
    await run();
    const due = (await list(await again('ana@example.com'))).notifications.filter((n) => n.kind === 'obligation_due');
    expect(due.map((n) => n.details.when)).toEqual(['today', 'soon']);
  });

  it('the centre hears of what is due even with email reminders off', async () => {
    const a = await ana();
    await request('PUT', '/v1/me/preferences', { dueReminders: false }, a.cookie);
    await run();
    expect(t.mail.jobs.some((j) => j.kind === 'obligations-due')).toBe(false);
    expect((await list(a.cookie)).notifications).toHaveLength(1);
  });

  it('AC-15.4: opening one lands on its object — in its space — and marks it read', async () => {
    const a = await ana();
    await request('PUT', '/v1/auth/session/space', { spaceId: a.business }, a.cookie);
    await run();
    const n = (await list(a.cookie)).notifications[0]!;
    const opened = await request('POST', `/v1/me/notifications/${n.id}/open`, undefined, a.cookie);
    expect(opened.json()).toEqual({ href: `/compromisos#ob-${a.bill}`, spaceId: a.personal });
    expect((await request('GET', '/v1/auth/session', undefined, a.cookie)).json().activeSpaceId).toBe(a.personal);
    expect(await list(a.cookie)).toMatchObject({ unread: 0, notifications: [{ read: true }] });
    // Someone else's notification cannot be opened.
    const luis = await signedIn('luis@example.com');
    expect((await request('POST', `/v1/me/notifications/${n.id}/open`, undefined, luis)).statusCode).toBe(404);
  });

  it('events across spaces: a member joining (to the owner), the trial ending, a failed charge — and none from a space you left', async () => {
    const a = await ana();
    const casa: string = (await request('POST', '/v1/spaces', { kind: 'household', name: 'Casa' }, a.cookie)).json().space.id;
    await request('POST', `/v1/spaces/${casa}/invitations`, { email: 'luis@example.com', role: 'contributor' }, a.cookie);
    const luis = await signedIn('luis@example.com');
    const job = t.mail.jobs.find((j) => j.kind === 'space-invitation');
    if (job?.kind !== 'space-invitation') throw new Error('no invitation');
    await request('POST', '/v1/invitations/accept', { token: new URL(job.acceptUrl).searchParams.get('token') }, luis);
    const offer = (await request('GET', `/v1/spaces/${a.business}/subscription/offer?cadence=quincenal&method=card`, undefined, a.cookie)).json().offer;
    await request('POST', `/v1/spaces/${a.business}/subscription/checkout`, { offerId: offer.id, acknowledged: [...DISCLOSURES] }, a.cookie);
    await request('POST', `/v1/spaces/${a.business}/subscription/payment-method`, { token: 'fake_decline_0002' }, a.cookie);
    t.clock.advance(11 * DAY);
    await run(); // day 11: the trials' reminders
    t.clock.advance(3 * DAY);
    await run(); // the trial ends: the first charge is declined
    const kinds = (await list(await again('ana@example.com'))).notifications.map((n) => [n.kind, n.href]);
    expect(kinds).toEqual(
      expect.arrayContaining([
        ['member_joined', `/espacios/${casa}/miembros`],
        ['trial_ending', '/ajustes#plan'],
        ['charge_failed', '/planes/pagar'],
      ]),
    );
    // Luis is not the owner: he hears of none of that.
    expect((await list(await again('luis@example.com'))).notifications.map((n) => n.kind)).not.toContain('member_joined');
    // Ana removes Luis; what was his to see from Casa is no longer listed for him.
    const luisCookie = await again('luis@example.com');
    await run();
    await request('POST', `/v1/spaces/${casa}/leave`, {}, luisCookie);
    expect((await list(luisCookie)).notifications.every((n) => n.space?.id !== casa)).toBe(true);
  });
});

const prefs = async (cookie: string) =>
  (await request('GET', '/v1/me/notifications/preferences', undefined, cookie)).json() as { categories: string[]; cannotTurnOff: string[]; spaces: { space: { id: string; kind: string }; modes: Record<string, string> }[] };
const choose = (cookie: string, spaceId: string, category: string, mode: string) => request('PUT', '/v1/me/notifications/preferences', { spaceId, category, mode }, cookie);

describe('US-084 choosing which notifications come, per space and per category', () => {
  it('FR-171: every space with its own categories, right away by default; a plan cannot be silenced, only held', async () => {
    const a = await ana();
    const p = await prefs(a.cookie);
    expect(p.categories).toEqual(['due', 'documents', 'plan', 'members', 'rules']);
    expect(p.cannotTurnOff).toEqual(['plan', 'rules']);
    expect(p.spaces.find((s) => s.space.id === a.personal)!.modes).toEqual({ due: 'instant', documents: 'instant', plan: 'instant', rules: 'instant' });
    expect(p.spaces.find((s) => s.space.id === a.business)!.modes).toEqual({ due: 'instant', documents: 'instant', plan: 'instant', members: 'instant', rules: 'instant' });

    expect((await choose(a.cookie, a.business, 'plan', 'off')).json().error.code).toBe('notification_required');
    expect((await choose(a.cookie, a.personal, 'members', 'off')).json().error.code).toBe('category_not_applicable');
    expect((await choose(a.cookie, a.business, 'due', 'loud')).statusCode).toBe(400);
    const ok = await choose(a.cookie, a.business, 'plan', 'digest');
    expect(ok.json().preferences.modes.plan).toBe('digest');
    // Not a space of yours: nothing to choose.
    const luis = await signedIn('luis@example.com');
    expect((await choose(luis, a.business, 'due', 'off')).statusCode).toBe(404);
  });

  it('FR-171: off in one space is off there only — no notice and no email from it, the other spaces untouched', async () => {
    const a = await ana();
    const shop = (await request('POST', `/v1/spaces/${a.business}/obligations`, { kind: 'recurring_bill', payee: 'Alquiler del local', amountMinor: '1500000', cadence: 'monthly', dayOfMonth: 15, startsOn: '2026-11-15' }, a.cookie, { 'idempotency-key': freshKey() })).json().obligation.id as string;
    expect((await choose(a.cookie, a.personal, 'due', 'off')).statusCode).toBe(200);
    await run();
    const { notifications } = await list(a.cookie);
    expect(notifications.map((n) => n.href)).toEqual([`/compromisos#ob-${shop}`]);
    const emails = t.mail.jobs.filter((j) => j.kind === 'obligations-due');
    expect(emails).toHaveLength(1);
    expect(emails[0]!.kind === 'obligations-due' && emails[0]!.spaceLabel).toBe('Negocio · Colmado Ana');
  });

  it('FR-171, FR-172: a digest holds the week quietly, then goes out once on Monday — one notice, one email, what it carried', async () => {
    const a = await ana();
    await choose(a.cookie, a.personal, 'due', 'digest');
    await run(); // Saturday the 14th
    let centre = await list(a.cookie);
    expect(centre.notifications).toMatchObject([{ kind: 'obligation_due', delivery: 'digest', read: false }]);
    expect(centre.unread).toBe(0); // listed, but it does not knock
    expect(t.mail.jobs.some((j) => j.kind === 'obligations-due')).toBe(false);

    t.clock.advance(2 * DAY); // Monday the 16th
    const first = (await run()).json();
    expect(first.digests).toBe(1);
    expect((await run()).json().digests).toBe(0);
    const cookie = await again('ana@example.com');
    centre = await list(cookie);
    const digest = centre.notifications.find((n) => n.kind === 'digest')!;
    expect(digest).toMatchObject({ href: '/avisos?resumen=2026-11-16', details: { weekOf: '2026-11-16', count: '1', spaces: '1' }, read: false, space: null });
    expect(centre.unread).toBe(1);
    const mails = t.mail.jobs.filter((j) => j.kind === 'notifications-digest');
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ weekOf: '2026-11-16', groups: [{ spaceLabel: 'Personal', counts: { due: 1 } }], preferencesUrl: 'https://app.ufe.test/ajustes#avisos' });

    // What the digest carried; Monday's own notice (the bill now lapsed) waits for next week's.
    const week = (await request('GET', '/v1/me/notifications?digest=2026-11-16', undefined, cookie)).json();
    expect(week.digest).toEqual({ weekOf: '2026-11-16' });
    expect(week.notifications.map((n: N) => n.details.when)).toEqual(['soon']);
    // Opening the digest reads the week.
    await request('POST', `/v1/me/notifications/${digest.id}/open`, undefined, cookie);
    expect((await request('GET', '/v1/me/notifications?digest=2026-11-16', undefined, cookie)).json().notifications.every((n: N) => n.read)).toBe(true);
    expect((await request('GET', '/v1/me/notifications?digest=2026-11-09', undefined, cookie)).statusCode).toBe(404);
  });
});
