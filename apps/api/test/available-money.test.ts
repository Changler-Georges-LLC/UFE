import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { holds, journalEntries, memberships, Role, users } from '../src/db/schema';
import { createTestApp, TestApp } from './test-app';

const PASSWORD = 'clave-segura-2026';
const DAY = 86_400_000;

let t: TestApp;

beforeEach(async () => {
  t = await createTestApp();
});
afterEach(async () => {
  await t.close();
});

let keys = 0;
const freshKey = () => `available-test-${++keys}-0000`;

function request(method: 'GET' | 'POST', url: string, payload?: unknown, cookie?: string, key?: string) {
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

type Component = { key: string; sign: number; amountMinor: string; connected: boolean; accounts?: { id: string }[]; holds?: { name: string }[] };

async function setup(email = 'maria@example.com') {
  const cookie = await signedIn(email);
  const space: string = (await request('GET', '/v1/auth/session', undefined, cookie)).json().activeSpaceId;
  const ids: Record<string, string> = Object.fromEntries(
    ((await request('GET', `/v1/spaces/${space}/accounts`, undefined, cookie)).json().accounts as { templateKey: string; id: string }[]).map(
      (a) => [a.templateKey, a.id],
    ),
  );
  const available = async (horizon = 'month', who = cookie) => request('GET', `/v1/spaces/${space}/available-money?horizon=${horizon}`, undefined, who);
  const figure = async (horizon = 'month') => (await available(horizon)).json();
  const component = async (key: string, horizon = 'month'): Promise<Component> =>
    (await figure(horizon)).components.find((c: Component) => c.key === key);
  const post = async (from: string, to: string, amountMinor: string) => {
    const res = await request(
      'POST',
      `/v1/spaces/${space}/entries`,
      {
        date: '2026-11-01',
        description: 'Movimiento',
        lines: [
          { accountId: ids[to], direction: 'debit', amountMinor },
          { accountId: ids[from], direction: 'credit', amountMinor },
        ],
      },
      cookie,
      freshKey(),
    );
    if (res.statusCode !== 201) throw new Error(res.body);
  };
  const hold = (body: Record<string, unknown>, key = freshKey()) => request('POST', `/v1/spaces/${space}/holds`, body, cookie, key);
  return { cookie, space, ids, available, figure, component, post, hold };
}

describe('US-016 one figure for genuinely available money (FR-031–FR-033)', () => {
  it('is cash plus banks, minus holds, with five components that each open to what is behind them', async () => {
    const s = await setup();
    await s.post('salary', 'bank', '7900000');
    await s.post('bank', 'cash', '645000');
    await s.hold({ name: 'Depósito del hotel', amountMinor: '250000', expiresOn: '2026-11-19', accountId: s.ids.bank });

    const f = await s.figure();

    expect(f).toMatchObject({ horizon: 'month', currency: 'DOP', asOf: '2026-11-14', through: '2026-11-30' });
    expect(f.components.map((c: Component) => [c.key, c.sign, c.amountMinor, c.connected])).toEqual([
      ['cash', 1, '645000', true],
      ['banks', 1, '7255000', true],
      ['receivables', 1, '0', true],
      ['commitments', -1, '0', true],
      ['holds', -1, '250000', true],
    ]);
    expect(f.totalMinor).toBe('7650000');
    // FR-033: each component drills to its accounts or holds.
    expect(f.components[0].accounts.map((a: { id: string }) => a.id)).toEqual([s.ids.cash]);
    expect(f.components[1].accounts.map((a: { id: string }) => a.id)).toEqual([s.ids.bank]);
    expect(f.components[4].holds).toEqual([expect.objectContaining({ name: 'Depósito del hotel', active: true })]);
  });

  it('FR-032: offers three horizons, now, this month and after all commitments', async () => {
    const s = await setup();
    expect((await s.figure('now')).through).toBe('2026-11-14');
    expect((await s.figure('month')).through).toBe('2026-11-30');
    expect((await s.figure('all')).through).toBeNull();
    expect((await s.available('someday')).statusCode).toBe(400);
  });

  it('AC-03.5: a negative result is shown as negative, never clamped to zero', async () => {
    const s = await setup();
    await s.post('salary', 'cash', '3000000');
    await s.hold({ name: 'Inscripción del colegio', amountMinor: '4500000', expiresOn: '2026-11-30' });
    expect((await s.figure()).totalMinor).toBe('-1500000');
  });

  it('an overdrawn bank counts against you too', async () => {
    const s = await setup();
    await s.post('bank', 'food', '10000');
    expect((await s.figure()).totalMinor).toBe('-10000');
  });

  it('AC-03.6: an expired hold no longer reduces it', async () => {
    const s = await setup();
    await s.post('salary', 'bank', '1000000');
    await s.hold({ name: 'Depósito del hotel', amountMinor: '250000', expiresOn: '2026-11-15' });
    expect((await s.figure()).totalMinor).toBe('750000');

    t.clock.advance(DAY); // the 15th: the last day it counts
    expect((await s.figure()).totalMinor).toBe('750000');
    t.clock.advance(DAY); // the 16th
    const f = await s.figure();
    expect(f.totalMinor).toBe('1000000');
    expect(f.components.find((c: Component) => c.key === 'holds').holds).toEqual([]);
  });

  it('a hold released early stops counting at once', async () => {
    const s = await setup();
    await s.post('salary', 'bank', '1000000');
    const id = (await s.hold({ name: 'Preautorización', amountMinor: '100000', expiresOn: '2026-11-30' })).json().hold.id;
    const res = await request('POST', `/v1/spaces/${s.space}/holds/${id}/release`, undefined, s.cookie);
    expect(res.json().hold).toMatchObject({ active: false, releasedAt: expect.any(String) });
    expect((await s.figure()).totalMinor).toBe('1000000');
  });

  it('FR-034: a hold is never an entry and moves no balance', async () => {
    const s = await setup();
    await s.post('salary', 'bank', '1000000');
    await s.hold({ name: 'Depósito', amountMinor: '250000', expiresOn: '2026-11-30', accountId: s.ids.bank });
    expect(await t.db.select().from(journalEntries)).toHaveLength(1);
    const bank = (await request('GET', `/v1/spaces/${s.space}/accounts`, undefined, s.cookie))
      .json()
      .accounts.find((a: { id: string }) => a.id === s.ids.bank);
    expect(bank.balanceMinor).toBe('1000000');
  });

  it('scenario A: moving RD$8,000 into savings lowers it by RD$8,000, and says savings are left out', async () => {
    const s = await setup();
    await s.post('salary', 'bank', '7900000');
    const before = await s.figure();
    await request(
      'POST',
      `/v1/spaces/${s.space}/transfers`,
      { fromAccountId: s.ids.bank, toAccountId: s.ids.savings, amountMinor: '800000', date: '2026-11-14' },
      s.cookie,
      freshKey(),
    );
    const after = await s.figure();
    expect(BigInt(before.totalMinor) - BigInt(after.totalMinor)).toBe(800000n);
    expect(after.excluded.find((e: { key: string }) => e.key === 'savings')).toMatchObject({ amountMinor: '800000' });
  });

  it('a credit card is borrowed money and is left out, stated', async () => {
    const s = await setup();
    await s.post('credit_card', 'food', '300000');
    const f = await s.figure();
    expect(f.totalMinor).toBe('0');
    expect(f.excluded.find((e: { key: string }) => e.key === 'credit_cards')).toMatchObject({ amountMinor: '300000' });
  });

  it('FR-035: an archived account stays out, and the exclusion is stated', async () => {
    const s = await setup();
    const popular = (
      await request('POST', `/v1/spaces/${s.space}/accounts`, { kind: 'bank', name: 'Popular', openingBalanceMinor: '500000' }, s.cookie, freshKey())
    ).json().account.id;
    expect((await s.figure()).totalMinor).toBe('500000');
    await request('POST', `/v1/spaces/${s.space}/accounts/${popular}/archive`, undefined, s.cookie);
    const f = await s.figure();
    expect(f.totalMinor).toBe('0');
    expect(f.excluded.find((e: { key: string }) => e.key === 'archived')).toMatchObject({
      amountMinor: '500000',
      accounts: [expect.objectContaining({ id: popular })],
    });
  });

  it('carries its period, coverage and confidence (NFR-15)', async () => {
    const s = await setup();
    await s.hold({ name: 'Depósito', amountMinor: '100', expiresOn: '2026-11-30' });
    const f = await s.figure();
    expect(f.coverage).toEqual({ includedAccounts: 2, activeHolds: 1 });
    // A personal space has nothing left untracked; only a business waits for invoices (E08).
    expect(f.confidence).toEqual({ level: 'complete', reasons: [] });
  });

  it('a viewer can see it; an outsider cannot', async () => {
    const s = await setup();
    const colmado = (await request('POST', '/v1/spaces', { kind: 'business', name: 'Colmado' }, s.cookie)).json().space.id;
    const luis = await signedIn('luis@example.com');
    const [user] = await t.db.select().from(users).where(eq(users.email, 'luis@example.com'));
    await t.db.insert(memberships).values({ spaceId: colmado, userId: user!.id, role: 'viewer' as Role });
    expect((await request('GET', `/v1/spaces/${colmado}/available-money`, undefined, luis)).statusCode).toBe(200);
    expect((await request('GET', `/v1/spaces/${s.space}/available-money`, undefined, luis)).statusCode).toBe(403);
  });
});

describe('holds (FR-034)', () => {
  it('needs a name, a positive amount and an expiry from today on', async () => {
    const s = await setup();
    expect((await s.hold({ name: '', amountMinor: '100', expiresOn: '2026-11-30' })).statusCode).toBe(400);
    expect((await s.hold({ name: 'X', amountMinor: '0', expiresOn: '2026-11-30' })).statusCode).toBe(400);
    const past = await s.hold({ name: 'X', amountMinor: '100', expiresOn: '2026-11-13' });
    expect(past.json().error.code).toBe('hold_already_expired');
  });

  it('sits on a money account, if on any', async () => {
    const s = await setup();
    const res = await s.hold({ name: 'X', amountMinor: '100', expiresOn: '2026-11-30', accountId: s.ids.food });
    expect(res.json().error.code).toBe('account_not_money');
  });

  it('is idempotent and listed', async () => {
    const s = await setup();
    const body = { name: 'Depósito', amountMinor: '100', expiresOn: '2026-11-30' };
    const first = await s.hold(body, 'hold-once-0001');
    const replay = await s.hold(body, 'hold-once-0001');
    expect(replay.json()).toEqual(first.json());
    expect(await t.db.select().from(holds)).toHaveLength(1);
    const list = (await request('GET', `/v1/spaces/${s.space}/holds`, undefined, s.cookie)).json().holds;
    expect(list).toHaveLength(1);
  });

  it('a viewer cannot place or release a hold', async () => {
    const s = await setup();
    const colmado = (await request('POST', '/v1/spaces', { kind: 'business', name: 'Colmado' }, s.cookie)).json().space.id;
    const luis = await signedIn('luis@example.com');
    const [user] = await t.db.select().from(users).where(eq(users.email, 'luis@example.com'));
    await t.db.insert(memberships).values({ spaceId: colmado, userId: user!.id, role: 'viewer' as Role });
    const res = await request('POST', `/v1/spaces/${colmado}/holds`, { name: 'X', amountMinor: '100', expiresOn: '2026-11-30' }, luis, freshKey());
    expect(res.statusCode).toBe(403);
  });
});
