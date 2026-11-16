import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { informalAgreements, informalSettlements, journalEntries } from '../src/db/schema';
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
const freshKey = () => `informal-test-${++keys}-0000`;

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

async function setup(email = 'yanet@example.com') {
  const cookie = await signedIn(email);
  const space: string = (await request('GET', '/v1/auth/session', undefined, cookie)).json().activeSpaceId;
  const read = async () =>
    (await request('GET', `/v1/spaces/${space}/accounts`, undefined, cookie)).json().accounts as {
      id: string;
      templateKey: string | null;
      name: string | null;
      type: string;
      moneyKind: string | null;
      balanceMinor: string;
    }[];
  const ids = Object.fromEntries((await read()).filter((a) => a.templateKey).map((a) => [a.templateKey, a.id]));
  const balanceOf = async (id: string) => (await read()).find((a) => a.id === id)!.balanceMinor;
  const agree = (body: Record<string, unknown>, key = freshKey()) =>
    request(
      'POST',
      `/v1/spaces/${space}/informal`,
      { direction: 'i_owe', counterparty: 'Ana', amountMinor: '1000000', startedOn: '2026-11-01', promisedOn: '2026-11-30', origin: { kind: 'money', accountId: ids.bank }, ...body },
      cookie,
      key,
    );
  const create = async (body: Record<string, unknown> = {}) => {
    const res = await agree(body);
    if (res.statusCode !== 201) throw new Error(res.body);
    return res.json().agreement;
  };
  const settle = (id: string, body: Record<string, unknown>, key = freshKey()) =>
    request('POST', `/v1/spaces/${space}/informal/${id}/settle`, { moneyAccountId: ids.bank, ...body }, cookie, key);
  const available = async (horizon = 'month') => (await request('GET', `/v1/spaces/${space}/available-money?horizon=${horizon}`, undefined, cookie)).json();
  const component = async (key: string, horizon = 'month') => (await available(horizon)).components.find((c: { key: string }) => c.key === key);
  return { cookie, space, ids, read, balanceOf, agree, create, settle, available, component };
}

// The test clock reads 2026-11-14.
describe('US-026 money I owe a person, with a promise date', () => {
  it('records the person, the amount and the promise, in an account of its own, with no interest', async () => {
    const s = await setup();
    const ana = await s.create({ note: 'Para la inscripción del colegio' });
    expect(ana).toMatchObject({
      direction: 'i_owe',
      counterparty: 'Ana',
      amountMinor: '1000000',
      outstandingMinor: '1000000',
      startedOn: '2026-11-01',
      promisedOn: '2026-11-30',
      promiseChanges: 0,
      state: 'open',
      note: 'Para la inscripción del colegio',
      settlements: [],
    });
    const accounts = await s.read();
    expect(accounts.find((a) => a.id === ana.accountId)).toMatchObject({ name: 'Debo a Ana', type: 'liability', moneyKind: null, balanceMinor: '1000000' });
    expect(await s.balanceOf(s.ids.bank!)).toBe('1000000');
  });

  it('FR-057: what I owe within the horizon is committed — and it never counted as my money', async () => {
    const s = await setup();
    await s.create({});
    const month = await s.available('month');
    // The RD$10,000 arrived in the bank but is owed by the 30th: it is not available.
    expect(month.totalMinor).toBe('0');
    const commitments = month.components.find((c: { key: string }) => c.key === 'commitments');
    expect(commitments.agreements).toEqual([expect.objectContaining({ counterparty: 'Ana', outstandingMinor: '1000000', overdue: false })]);
    // Promised after today: not due now.
    expect((await s.component('commitments', 'now')).amountMinor).toBe('0');
  });

  it('someone paying for me is a debt too, against the expense', async () => {
    const s = await setup();
    const luis = await s.create({ counterparty: 'Luis', amountMinor: '350000', origin: { kind: 'expense', categoryAccountId: s.ids.utilities } });
    expect(await s.balanceOf(s.ids.utilities!)).toBe('350000');
    expect(await s.balanceOf(s.ids.bank!)).toBe('0');
    expect(luis.outstandingMinor).toBe('350000');
  });

  it('paid back in part, then in full; never more than is owed', async () => {
    const s = await setup();
    const ana = await s.create({});
    const part = (await s.settle(ana.id, { amountMinor: '400000', settledOn: '2026-11-12' })).json().agreement;
    expect(part).toMatchObject({ outstandingMinor: '600000', state: 'open' });
    expect(part.settlements).toEqual([expect.objectContaining({ amountMinor: '400000', settledOn: '2026-11-12', reversalEntryId: null })]);
    const over = await s.settle(ana.id, { amountMinor: '700000' });
    expect(over.json().error).toMatchObject({ code: 'settlement_exceeds_owed', details: { owedMinor: '600000' } });
    const rest = (await s.settle(ana.id, {})).json().agreement;
    expect(rest).toMatchObject({ outstandingMinor: '0', state: 'settled' });
    expect(await s.balanceOf(s.ids.bank!)).toBe('0');
    expect((await s.settle(ana.id, {})).json().error.code).toBe('already_settled');
    expect((await s.component('commitments')).amountMinor).toBe('0');
  });

  it('a promise that passes is overdue and still owed; a new promise is counted', async () => {
    const s = await setup();
    const ana = await s.create({ promisedOn: '2026-11-10' });
    const list = (await request('GET', `/v1/spaces/${s.space}/informal`, undefined, s.cookie)).json().agreements;
    expect(list[0].state).toBe('overdue');
    expect((await s.component('commitments', 'now')).agreements).toEqual([expect.objectContaining({ overdue: true })]);
    const moved = (await request('POST', `/v1/spaces/${s.space}/informal/${ana.id}/promise`, { promisedOn: '2026-12-15' }, s.cookie)).json().agreement;
    expect(moved).toMatchObject({ promisedOn: '2026-12-15', promiseChanges: 1, state: 'open' });
    expect((await s.component('commitments', 'month')).amountMinor).toBe('0');
    const back = await request('POST', `/v1/spaces/${s.space}/informal/${ana.id}/promise`, { promisedOn: '2026-10-01' }, s.cookie);
    expect(back.json().error.code).toBe('promise_before_start');
  });
});

describe('FR-057 money a person owes me is a receivable', () => {
  it('lent from the bank, it leaves my money and waits as a receivable until its promise', async () => {
    const s = await setup();
    await request(
      'POST',
      `/v1/spaces/${s.space}/entries`,
      {
        date: '2026-11-01',
        description: 'Saldo inicial',
        lines: [
          { accountId: s.ids.bank, direction: 'debit', amountMinor: '2000000' },
          { accountId: s.ids.opening_balance, direction: 'credit', amountMinor: '2000000' },
        ],
      },
      s.cookie,
      freshKey(),
    );
    const pedro = await s.create({ direction: 'owed_to_me', counterparty: 'Pedro', amountMinor: '500000', promisedOn: '2026-11-25' });
    const accounts = await s.read();
    expect(accounts.find((a) => a.id === pedro.accountId)).toMatchObject({ name: 'Pedro me debe', type: 'asset', moneyKind: null, balanceMinor: '500000' });
    expect(await s.balanceOf(s.ids.bank!)).toBe('1500000');
    // This month: RD$15,000 in the bank plus RD$5,000 Pedro promised by the 25th.
    const month = await s.available('month');
    const receivables = month.components.find((c: { key: string }) => c.key === 'receivables');
    expect(receivables).toMatchObject({ amountMinor: '500000', connected: true });
    expect(month.totalMinor).toBe('2000000');
    // Today Pedro has not paid, so it is not money now.
    expect((await s.available('now')).totalMinor).toBe('1500000');
  });

  it('a broken promise stops counting; being paid back brings the money home', async () => {
    const s = await setup();
    const pedro = await s.create({ direction: 'owed_to_me', counterparty: 'Pedro', amountMinor: '500000', promisedOn: '2026-11-05', origin: { kind: 'opening' } });
    expect((await s.component('receivables')).amountMinor).toBe('0');
    const list = (await request('GET', `/v1/spaces/${s.space}/informal`, undefined, s.cookie)).json().agreements;
    expect(list[0]).toMatchObject({ state: 'overdue', outstandingMinor: '500000' });
    const paid = (await s.settle(pedro.id, { amountMinor: '200000' })).json().agreement;
    expect(paid.outstandingMinor).toBe('300000');
    expect(await s.balanceOf(s.ids.bank!)).toBe('200000');
    expect(await s.balanceOf(pedro.accountId)).toBe('300000');
  });

  it('nobody pays my bills for someone else: an expense origin is only for what I owe', async () => {
    const s = await setup();
    const res = await s.agree({ direction: 'owed_to_me', origin: { kind: 'expense', categoryAccountId: s.ids.food } });
    expect(res.json().error.code).toBe('origin_not_allowed');
  });
});

describe('retries, refusals and history', () => {
  it('the same key replays; settlements replay too; a reversed settlement brings the debt back', async () => {
    const s = await setup();
    const key = freshKey();
    const a = (await s.agree({}, key)).json().agreement;
    expect((await s.agree({}, key)).json().agreement.id).toBe(a.id);
    expect(await t.db.select().from(informalAgreements)).toHaveLength(1);
    const sk = freshKey();
    await s.settle(a.id, { amountMinor: '100000' }, sk);
    await s.settle(a.id, { amountMinor: '100000' }, sk);
    expect((await s.settle(a.id, { amountMinor: '200000' }, sk)).json().error.code).toBe('idempotency_key_reused');
    expect(await t.db.select().from(informalSettlements)).toHaveLength(1);
    const [settlement] = await t.db.select().from(informalSettlements);
    await request('POST', `/v1/spaces/${s.space}/entries/${settlement!.entryId}/reversal`, { reason: 'wrong_amount' }, s.cookie, freshKey());
    const list = (await request('GET', `/v1/spaces/${s.space}/informal`, undefined, s.cookie)).json().agreements;
    expect(list[0].outstandingMinor).toBe('1000000');
    expect(list[0].settlements[0].reversalEntryId).toBeTruthy();
  });

  it('refuses a promise before the start, money through a non-money account, outsiders; settlements are history', async () => {
    const s = await setup();
    expect((await s.agree({ promisedOn: '2026-10-01' })).json().error.code).toBe('promise_before_start');
    expect((await s.agree({ origin: { kind: 'money', accountId: s.ids.food } })).json().error.code).toBe('account_not_money');
    expect((await s.agree({ origin: { kind: 'expense', categoryAccountId: s.ids.salary } })).json().error.code).toBe('account_not_expense');
    expect((await s.agree({ direction: 'lent' })).statusCode).toBe(400);
    expect((await s.agree({ counterparty: ' ' })).statusCode).toBe(400);
    expect(await t.db.select().from(journalEntries)).toHaveLength(0);
    const a = await s.create({});
    await s.settle(a.id, { amountMinor: '100000' });
    const outsider = await signedIn('pedro@example.com');
    expect((await request('GET', `/v1/spaces/${s.space}/informal`, undefined, outsider)).statusCode).toBe(403);
    expect((await s.settle(a.id, { amountMinor: '1' })).statusCode).toBe(200);
    const code = await t.db
      .update(informalSettlements)
      .set({ amountMinor: 1n })
      .then(
        () => null,
        (e: { code?: string; cause?: { code?: string } }) => e.cause?.code ?? e.code,
      );
    expect(code).toBe('UF002');
  });
});
