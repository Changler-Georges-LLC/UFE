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

let keys = 0;
const freshKey = () => `summary-test-${++keys}-0000`;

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

type Acc = { id: string; templateKey: string | null; balanceMinor: string };

type Row = { id: string; templateKey: string | null; group: string; openingMinor: string; movementMinor: string; closingMinor: string };

async function space(kind: 'business' | 'personal', email = 'dona@example.com') {
  const cookie = await signedIn(email);
  const id: string =
    kind === 'business'
      ? (await request('POST', '/v1/spaces', { kind: 'business', name: 'Colmado Doña Rosa' }, cookie)).json().space.id
      : (await request('GET', '/v1/spaces', undefined, cookie)).json().spaces[0].id;
  const list = async (): Promise<Acc[]> => (await request('GET', `/v1/spaces/${id}/accounts`, undefined, cookie)).json().accounts;
  const ids = Object.fromEntries((await list()).filter((a) => a.templateKey).map((a) => [a.templateKey, a.id])) as Record<string, string>;
  const post = async (path: string, body: Record<string, unknown>) => {
    const res = await request('POST', `/v1/spaces/${id}/${path}`, body, cookie, freshKey());
    if (res.statusCode >= 300) throw new Error(`${path}: ${res.body}`);
    return res.json();
  };
  const rollover = async (month: string) => (await request('GET', `/v1/spaces/${id}/periods/rollover?month=${month}`, undefined, cookie)).json().rollover;
  return { cookie, id, ids, list, post, rollover };
}

/** A small deterministic generator, so a failing sequence can be replayed from its seed. */
function prng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

function sameAtBoundary(october: { accounts: Row[] }, november: { accounts: Row[] }) {
  const closing = new Map(october.accounts.map((a) => [a.id, a.closingMinor]));
  const opening = new Map(november.accounts.map((a) => [a.id, a.openingMinor]));
  // Every account that closed October with something opens November with exactly that, and the other way round.
  for (const [id, c] of closing) expect({ id, opening: opening.get(id) ?? '0' }).toEqual({ id, opening: c });
  for (const [id, o] of opening) expect({ id, closing: closing.get(id) ?? '0' }).toEqual({ id, closing: o });
}

// The test clock reads 2026-11-14.
describe('US-053 a month summary on any day', () => {
  it('FR-106, FR-107: income, spending, what was set aside, how debt moved — and saving is not earning', async () => {
    const p = await space('personal', 'ana@example.com');
    const account = async (body: Record<string, unknown>) => (await p.post('accounts', body)).account.id as string;
    const savings = await account({ kind: 'savings', name: 'Ahorros BHD' });
    const card = await account({ kind: 'credit_card', name: 'Visa BHD' });
    const goalAccount = await account({ kind: 'bank', name: 'Cuenta del viaje' });
    await p.post('goals', { name: 'Viaje', targetMinor: '5000000', targetDate: '2027-06-30', linkedAccountId: goalAccount });
    // A goal tracking the everyday cash does not make every payment from it a withdrawal from savings.
    await p.post('goals', { name: 'Fondo de emergencia', targetMinor: '9000000', targetDate: '2027-12-31', linkedAccountId: p.ids.cash });
    const entry = (date: string, description: string, debit: string, credit: string, amountMinor: string) =>
      p.post('entries', { date, description, lines: [{ accountId: debit, direction: 'debit', amountMinor }, { accountId: credit, direction: 'credit', amountMinor }] });

    // October leaves a card balance to carry.
    await entry('2026-10-20', 'Gasolina', p.ids.other_expense!, card, '150000');
    await entry('2026-11-02', 'Salario', p.ids.cash!, p.ids.salary!, '4000000');
    await entry('2026-11-04', 'Supermercado', p.ids.food!, card, '650000');
    await p.post('transfers', { fromAccountId: p.ids.cash, toAccountId: card, amountMinor: '300000', date: '2026-11-06' });
    await p.post('transfers', { fromAccountId: p.ids.cash, toAccountId: savings, amountMinor: '1000000', date: '2026-11-07' });
    await p.post('transfers', { fromAccountId: p.ids.cash, toAccountId: goalAccount, amountMinor: '250000', date: '2026-11-08' });
    await p.post('transfers', { fromAccountId: savings, toAccountId: p.ids.cash, amountMinor: '100000', date: '2026-11-09' });
    // Interest paid into savings is income, not money moved.
    await entry('2026-11-10', 'Intereses', savings, p.ids.other_income!, '5000');

    const s = (await request('GET', `/v1/spaces/${p.id}/periods/summary?month=2026-11`, undefined, p.cookie)).json().summary;
    expect(s).toMatchObject({
      month: '2026-11',
      asOf: '2026-11-14',
      complete: false,
      daysElapsed: 14,
      daysInMonth: 30,
      incomeMinor: '4005000',
      spendingMinor: '650000',
      earnedMinor: '3355000',
      savings: { movedInMinor: '1250000', movedOutMinor: '100000', netMinor: '1150000' },
      debt: { openingMinor: '150000', closingMinor: '500000', changeMinor: '350000', borrowedMinor: '650000', repaidMinor: '300000' },
      nextMonth: '2026-12',
    });
    // FR-107: moving money into savings changes where it is, not how much there is.
    expect(BigInt(s.position.closingMinor) - BigInt(s.position.openingMinor)).toBe(BigInt(s.earnedMinor));

    const october = (await request('GET', `/v1/spaces/${p.id}/periods/summary?month=2026-10`, undefined, p.cookie)).json().summary;
    expect(october).toMatchObject({ complete: true, asOf: '2026-10-31', daysElapsed: 31, daysInMonth: 31, spendingMinor: '150000', debt: { openingMinor: '0', closingMinor: '150000' } });
    // What October carried is what November's summary opens with.
    expect(october.position.closingMinor).toBe(s.position.openingMinor);
  });

  it('a household summary leaves private accounts out, and a future month is refused', async () => {
    const cookie = await signedIn('ana@example.com');
    const casa: string = (await request('POST', '/v1/spaces', { kind: 'household', name: 'Casa' }, cookie)).json().space.id;
    await request('POST', `/v1/spaces/${casa}/accounts`, { kind: 'savings', name: 'Mis ahorros', openingBalanceMinor: '900000', openingDate: '2026-11-03' }, cookie, freshKey());
    const s = (await request('GET', `/v1/spaces/${casa}/periods/summary`, undefined, cookie)).json().summary;
    expect(s).toMatchObject({ month: '2026-11', savings: { netMinor: '0' }, position: { closingMinor: '0' } });
    expect((await request('GET', `/v1/spaces/${casa}/periods/summary?month=2027-01`, undefined, cookie)).json().error.code).toBe('month_in_future');
  });
});
