import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { dueReminders, memberships, users } from '../src/db/schema';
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
const freshKey = () => `reminder-test-${++keys}-0000`;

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

async function setup(email = 'marta@example.com') {
  const cookie = await signedIn(email);
  const space: string = (await request('GET', '/v1/auth/session', undefined, cookie)).json().activeSpaceId;
  const ids: Record<string, string> = Object.fromEntries(
    ((await request('GET', `/v1/spaces/${space}/accounts`, undefined, cookie)).json().accounts as { id: string; templateKey: string }[]).map(
      (a) => [a.templateKey, a.id],
    ),
  );
  const post = (path: string, body: unknown) =>
    request('POST', `/v1/spaces/${space}/${path}`, body, cookie, { 'idempotency-key': freshKey() });
  return { cookie, space, ids, post };
}

const run = () => request('POST', '/v1/internal/reminders/run', undefined, undefined, { 'x-internal-token': TOKEN });
const digests = () => t.mail.jobs.filter((j) => j.kind === 'obligations-due');

// The test clock reads 2026-11-14 (10:00 in Santo Domingo).
describe('US-027 what is coming due, before it is late', () => {
  it('emails one digest with what is due in the next days and what just passed unpaid', async () => {
    const s = await setup();
    await s.post('obligations', { kind: 'recurring_bill', payee: 'Edesur', amountMinor: '250000', cadence: 'monthly', dayOfMonth: 15, startsOn: '2026-11-01' });
    await s.post('obligations', { kind: 'subscription', payee: 'Netflix', amountMinor: '59900', cadence: 'monthly', dayOfMonth: 14, startsOn: '2026-11-01' });
    await s.post('obligations', { kind: 'one_off', payee: 'Plomero', amountMinor: '300000', startsOn: '2026-11-12' });
    await s.post('obligations', { kind: 'one_off', payee: 'Más adelante', amountMinor: '100', startsOn: '2026-11-30' });
    await s.post('informal', {
      direction: 'i_owe',
      counterparty: 'Ana',
      amountMinor: '1000000',
      startedOn: '2026-11-01',
      promisedOn: '2026-11-16',
      origin: { kind: 'opening' },
    });
    const res = await run();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ emails: 1, items: 4, trialReminders: 0, charges: 0, digests: 0, creditExpired: 0 });
    const [mail] = digests();
    expect(mail).toMatchObject({
      to: 'marta@example.com',
      locale: 'es',
      spaceLabel: 'Personal',
      currency: 'DOP',
      totalMinor: '1609900',
      url: 'https://app.ufe.test/compromisos',
      preferencesUrl: 'https://app.ufe.test/ajustes#avisos',
    });
    if (mail?.kind !== 'obligations-due') throw new Error('no digest');
    expect(mail.items).toEqual([
      { label: 'Plomero', dueOn: '2026-11-12', amountMinor: '300000', when: 'late' },
      { label: 'Netflix', dueOn: '2026-11-14', amountMinor: '59900', when: 'today' },
      { label: 'Edesur', dueOn: '2026-11-15', amountMinor: '250000', when: 'soon' },
      { label: 'Ana', dueOn: '2026-11-16', amountMinor: '1000000', when: 'soon' },
    ]);
  });

  it('tells each thing once while it is coming and once if it lapses — never every morning', async () => {
    const s = await setup();
    await s.post('obligations', { kind: 'one_off', payee: 'Colegio', amountMinor: '500000', startsOn: '2026-11-16' });
    await run();
    await run();
    expect(digests()).toHaveLength(1);
    // Three days on, it is past due and unpaid: one more email, as late.
    t.clock.advance(3 * DAY);
    await run();
    expect(digests()).toHaveLength(2);
    const last = digests()[1];
    if (last?.kind !== 'obligations-due') throw new Error('no digest');
    expect(last.items).toEqual([{ label: 'Colegio', dueOn: '2026-11-16', amountMinor: '500000', when: 'late' }]);
    await run();
    expect(digests()).toHaveLength(2);
  });

  it('paid, skipped or nothing due: nothing is sent', async () => {
    const s = await setup();
    const bill = (
      await s.post('obligations', { kind: 'one_off', payee: 'Colegio', amountMinor: '500000', startsOn: '2026-11-16' })
    ).json().obligation;
    await s.post(`obligations/${bill.id}/instances/2026-11-16/mark-paid`, {});
    expect((await run()).json()).toEqual({ emails: 0, items: 0, trialReminders: 0, charges: 0, digests: 0, creditExpired: 0 });
    expect(digests()).toHaveLength(0);
  });

  it('turning reminders off stops them; it can be turned back on', async () => {
    const s = await setup();
    expect((await request('GET', '/v1/me/preferences', undefined, s.cookie)).json()).toEqual({ dueReminders: true });
    expect((await request('PUT', '/v1/me/preferences', { dueReminders: false }, s.cookie)).json()).toEqual({ dueReminders: false });
    await s.post('obligations', { kind: 'one_off', payee: 'Colegio', amountMinor: '500000', startsOn: '2026-11-15' });
    await run();
    expect(digests()).toHaveLength(0);
    await request('PUT', '/v1/me/preferences', { dueReminders: true }, s.cookie);
    await run();
    expect(digests()).toHaveLength(1);
    expect((await request('PUT', '/v1/me/preferences', { dueReminders: 'sí' }, s.cookie)).statusCode).toBe(400);
  });

  it('in a shared space, owners and administrators hear about it in their own language; viewers do not', async () => {
    const s = await setup();
    const casa = (await request('POST', '/v1/spaces', { kind: 'household', name: 'Casa Peralta' }, s.cookie)).json().space.id;
    for (const [email, role, locale] of [
      ['admin@example.com', 'administrator', 'en'],
      ['viewer@example.com', 'viewer', 'es'],
    ] as const) {
      await signedIn(email);
      const [user] = await t.db.select().from(users).where(eq(users.email, email));
      await t.db.update(users).set({ locale }).where(eq(users.id, user!.id));
      await t.db.insert(memberships).values({ spaceId: casa, userId: user!.id, role });
    }
    await request(
      'POST',
      `/v1/spaces/${casa}/obligations`,
      { kind: 'one_off', payee: 'Agua', amountMinor: '80000', startsOn: '2026-11-15' },
      s.cookie,
      { 'idempotency-key': freshKey() },
    );
    expect((await run()).json()).toEqual({ emails: 2, items: 2, trialReminders: 0, charges: 0, digests: 0, creditExpired: 0 });
    const sent = digests().map((d) => (d.kind === 'obligations-due' ? [d.to, d.spaceLabel] : []));
    expect(sent).toEqual(
      expect.arrayContaining([
        ['marta@example.com', 'Hogar · Casa Peralta'],
        ['admin@example.com', 'Household · Casa Peralta'],
      ]),
    );
    expect(await t.db.select().from(dueReminders)).toHaveLength(2);
  });

  it('one email that cannot be sent is skipped: everyone after it still hears, and the run finishes', async () => {
    const first = await setup('primero@example.com');
    const second = await setup('segunda@example.com');
    for (const s of [first, second]) {
      await s.post('obligations', { kind: 'recurring_bill', payee: 'Edesur', amountMinor: '250000', cadence: 'monthly', dayOfMonth: 15, startsOn: '2026-11-01' });
    }
    t.mail.refuse.add('primero@example.com');
    const res = await run();
    expect(res.statusCode).toBe(200);
    expect(digests().map((j) => j.to)).toEqual(['segunda@example.com']);
    // The person whose email failed still has it in the notification centre.
    const notices = await request('GET', '/v1/me/notifications', undefined, first.cookie);
    expect(notices.statusCode).toBe(200);
    expect(JSON.stringify(notices.json())).toContain('Edesur');
  });

  it('only the internal token can start a run', async () => {
    await setup();
    expect((await request('POST', '/v1/internal/reminders/run')).statusCode).toBe(401);
    expect((await request('POST', '/v1/internal/reminders/run', undefined, undefined, { 'x-internal-token': 'wrong-token-0123456789' })).statusCode).toBe(401);
    // A signed-in person cannot start it either.
    const cookie = await signedIn('otro@example.com');
    expect((await request('POST', '/v1/internal/reminders/run', undefined, cookie)).statusCode).toBe(401);
  });
});

describe('without an internal token configured', () => {
  it('the route does not exist', async () => {
    const plain = await createTestApp();
    const res = await plain.app.inject({ method: 'POST', url: '/v1/internal/reminders/run', headers: { 'x-internal-token': TOKEN } });
    expect(res.statusCode).toBe(404);
    await plain.close();
  });
});
