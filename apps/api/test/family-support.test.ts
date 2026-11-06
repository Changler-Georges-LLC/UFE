import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import type { Role } from '../src/db/schema';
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
const freshKey = () => `support-test-${++keys}-0000`;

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

async function join(ownerCookie: string, spaceId: string, email: string, role: Role, memberCookie: string) {
  await request('POST', `/v1/spaces/${spaceId}/invitations`, { email, role }, ownerCookie);
  const job = t.mail.jobs.at(-1);
  if (job?.kind !== 'space-invitation') throw new Error('no invitation email');
  const res = await request('POST', '/v1/invitations/accept', { token: new URL(job.acceptUrl).searchParams.get('token') }, memberCookie);
  if (res.statusCode !== 200) throw new Error(`accept failed: ${res.body}`);
}

async function setup(email = 'rosa@example.com') {
  const cookie = await signedIn(email);
  const space: string = (await request('GET', '/v1/auth/session', undefined, cookie)).json().activeSpaceId;
  const accounts = (await request('GET', `/v1/spaces/${space}/accounts`, undefined, cookie)).json().accounts as { id: string; templateKey: string | null; balanceMinor: string }[];
  const ids = Object.fromEntries(accounts.filter((a) => a.templateKey).map((a) => [a.templateKey, a.id])) as Record<string, string>;
  const url = (path = '') => `/v1/spaces/${space}/obligations${path}`;
  const add = (body: Record<string, unknown>, key = freshKey()) =>
    request('POST', url(), { kind: 'family_support', payee: 'Mamá en Nueva York', amountMinor: '1000000', cadence: 'monthly', dayOfMonth: 20, startsOn: '2026-11-01', destinationCountry: 'us', ...body }, cookie, key);
  const balance = async (id: string) =>
    ((await request('GET', `/v1/spaces/${space}/accounts`, undefined, cookie)).json().accounts as { id: string; balanceMinor: string }[]).find((a) => a.id === id)!.balanceMinor;
  return { cookie, space, ids, url, add, balance };
}

// The test clock reads 2026-11-14.
describe('US-038 support sent to relatives, in committed outflows', () => {
  it('FR-079: records who receives it, how much, how often and the country it goes to', async () => {
    const s = await setup();
    const res = await s.add({ note: 'Para sus medicinas' });
    expect(res.statusCode).toBe(201);
    expect(res.json().obligation).toMatchObject({
      kind: 'family_support',
      payee: 'Mamá en Nueva York',
      amountMinor: '1000000',
      cadence: 'monthly',
      dayOfMonth: 20,
      destinationCountry: 'US',
      categoryAccountId: s.ids.family_support,
      note: 'Para sus medicinas',
      next: expect.objectContaining({ dueOn: '2026-11-20' }),
    });
    // Within the country, there is no country to name.
    expect((await s.add({ payee: 'Papá en Santiago', destinationCountry: undefined })).json().obligation.destinationCountry).toBeNull();
  });

  it('it appears in committed outflows — the emergency fund\u2019s month and Disponible real — rather than disappearing', async () => {
    const s = await setup();
    await s.add({});
    await s.add({ payee: 'Hermano en Madrid', amountMinor: '600000', cadence: 'twice_monthly', dayOfMonth: undefined, destinationCountry: 'ES' });
    const commitments = (await request('GET', `/v1/spaces/${s.space}/goals/commitments`, undefined, s.cookie)).json().commitments;
    expect(commitments.lines.map((l: { payee: string; kind: string; monthlyMinor: string }) => [l.payee, l.kind, l.monthlyMinor])).toEqual([
      ['Hermano en Madrid', 'family_support', '1200000'],
      ['Mamá en Nueva York', 'family_support', '1000000'],
    ]);
    const available = (await request('GET', `/v1/spaces/${s.space}/available-money?horizon=month`, undefined, s.cookie)).json();
    const owed = available.components.find((c: { key: string }) => c.key === 'commitments');
    expect(owed.obligations.map((o: { payee: string }) => o.payee)).toContain('Mamá en Nueva York');
  });

  it('sending it is a payment like any other — to the family-support category, never the recipient\u2019s income', async () => {
    const s = await setup();
    await request(
      'POST',
      `/v1/spaces/${s.space}/entries`,
      { date: '2026-11-01', description: 'Salario', lines: [{ accountId: s.ids.bank, direction: 'debit', amountMinor: '5000000' }, { accountId: s.ids.salary, direction: 'credit', amountMinor: '5000000' }] },
      s.cookie,
      freshKey(),
    );
    const support = (await s.add({})).json().obligation;
    const paid = await request('POST', s.url(`/${support.id}/instances/2026-11-20/pay`), { paymentAccountId: s.ids.bank, paidOn: '2026-11-14' }, s.cookie, freshKey());
    expect(paid.statusCode).toBe(200);
    expect(await s.balance(s.ids.family_support!)).toBe('1000000');
    expect(await s.balance(s.ids.bank!)).toBe('4000000');
  });

  it('a country only for support, and a real two-letter code', async () => {
    const s = await setup();
    expect((await s.add({ destinationCountry: 'USA' })).statusCode).toBe(400);
    const bill = await request('POST', s.url(), { kind: 'recurring_bill', payee: 'Edesur', amountMinor: '1', cadence: 'monthly', dayOfMonth: 5, startsOn: '2026-11-01', destinationCountry: 'US' }, s.cookie, freshKey());
    expect(bill.json().error.code).toBe('country_not_allowed');
    // Support is sent over time: monthly by default, on its day; it is never a single date.
    expect((await s.add({ cadence: undefined, dayOfMonth: 5 })).json().obligation.cadence).toBe('monthly');
    expect((await s.add({ cadence: undefined, dayOfMonth: undefined })).json().error.code).toBe('day_of_month_mismatch');
    expect((await s.add({ cadence: 'once' })).statusCode).toBe(400);
  });

  it('in a household it goes to the dependents\u2019 costs when there is no family-support category', async () => {
    const s = await setup();
    const casa: string = (await request('POST', '/v1/spaces', { kind: 'household', name: 'Casa' }, s.cookie)).json().space.id;
    const chart = (await request('GET', `/v1/spaces/${casa}/accounts`, undefined, s.cookie)).json().accounts as { id: string; templateKey: string | null }[];
    const res = await request(
      'POST',
      `/v1/spaces/${casa}/obligations`,
      { kind: 'family_support', payee: 'Abuela en Santiago', amountMinor: '500000', cadence: 'monthly', dayOfMonth: 1, startsOn: '2026-11-01' },
      s.cookie,
      freshKey(),
    );
    expect(res.json().obligation.categoryAccountId).toBe(chart.find((a) => a.templateKey === 'dependents')!.id);
  });
});
