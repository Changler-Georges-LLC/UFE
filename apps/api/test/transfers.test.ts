import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { journalEntries, journalLines, memberships, Role, users } from '../src/db/schema';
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
const freshKey = () => `transfer-test-${++keys}-0000`;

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

type Acc = { id: string; type: string; templateKey: string | null; name: string | null; balanceMinor: string; isGroup: boolean; moneyKind: string | null };

async function setup(email = 'maria@example.com') {
  const cookie = await signedIn(email);
  const space: string = (await request('GET', '/v1/auth/session', undefined, cookie)).json().activeSpaceId;
  const list = async (): Promise<Acc[]> => (await request('GET', `/v1/spaces/${space}/accounts`, undefined, cookie)).json().accounts;
  const byKey = async () => Object.fromEntries((await list()).map((a) => [a.templateKey ?? a.name ?? a.id, a]));
  const ids = Object.fromEntries(Object.entries(await byKey()).map(([k, a]) => [k, a.id]));
  const transfer = (body: Record<string, unknown>, key = freshKey(), who = cookie, spaceId = space) =>
    request('POST', `/v1/spaces/${spaceId}/transfers`, { date: '2026-11-02', ...body }, who, key);
  /** The figures a transfer must never move: income, spending and net worth (INV-06). */
  const figures = async () => {
    const accounts = (await list()).filter((a) => !a.isGroup);
    const sum = (type: string) => accounts.filter((a) => a.type === type).reduce((s, a) => s + BigInt(a.balanceMinor), 0n);
    return { income: sum('income'), expense: sum('expense'), netWorth: sum('asset') - sum('liability') };
  };
  return { cookie, space, ids, list, byKey, transfer, figures };
}

async function fund(s: Awaited<ReturnType<typeof setup>>, to: string, amountMinor: string) {
  const res = await request(
    'POST',
    `/v1/spaces/${s.space}/entries`,
    {
      date: '2026-11-01',
      description: 'Salario',
      lines: [
        { accountId: s.ids[to], direction: 'debit', amountMinor },
        { accountId: s.ids.salary, direction: 'credit', amountMinor },
      ],
    },
    s.cookie,
    freshKey(),
  );
  if (res.statusCode !== 201) throw new Error(res.body);
}

describe('US-014 move money between your own accounts', () => {
  it('AC-03.1: RD$8,000 between own accounts moves both balances and nothing else', async () => {
    const s = await setup();
    await fund(s, 'bank', '7900000');
    const before = await s.figures();

    const res = await s.transfer({ fromAccountId: s.ids.bank, toAccountId: s.ids.savings, amountMinor: '800000' });

    expect(res.statusCode).toBe(201);
    expect(res.json().entry).toMatchObject({
      isTransfer: true,
      description: 'Transferencia',
      lines: [
        { accountId: s.ids.savings, direction: 'debit', amountMinor: '800000' },
        { accountId: s.ids.bank, direction: 'credit', amountMinor: '800000' },
      ],
    });
    const after = await s.byKey();
    expect(after.bank!.balanceMinor).toBe('7100000');
    expect(after.savings!.balanceMinor).toBe('800000');
    expect(await s.figures()).toEqual(before);
  });

  it('paying the credit card is a transfer: the card owes less, the bank holds less, no new spending', async () => {
    const s = await setup();
    await fund(s, 'bank', '1000000');
    // A purchase on the card: spending happens here, once.
    await request(
      'POST',
      `/v1/spaces/${s.space}/entries`,
      {
        date: '2026-11-01',
        description: 'Supermercado',
        lines: [
          { accountId: s.ids.food, direction: 'debit', amountMinor: '300000' },
          { accountId: s.ids.credit_card, direction: 'credit', amountMinor: '300000' },
        ],
      },
      s.cookie,
      freshKey(),
    );
    const before = await s.figures();

    await s.transfer({ fromAccountId: s.ids.bank, toAccountId: s.ids.credit_card, amountMinor: '300000', description: 'Pago Visa' });

    const after = await s.byKey();
    expect(after.credit_card!.balanceMinor).toBe('0');
    expect(after.bank!.balanceMinor).toBe('700000');
    // INV-08: the card payment does not count the purchase twice.
    expect(after.food!.balanceMinor).toBe('300000');
    expect(await s.figures()).toEqual(before);
  });

  it('works with accounts you added yourself', async () => {
    const s = await setup();
    const popular = (
      await request('POST', `/v1/spaces/${s.space}/accounts`, { kind: 'bank', name: 'Popular', openingBalanceMinor: '500000' }, s.cookie, freshKey())
    ).json().account.id;
    const tpago = (await request('POST', `/v1/spaces/${s.space}/accounts`, { kind: 'payment', name: 'tPago' }, s.cookie, freshKey())).json()
      .account.id;

    const res = await s.transfer({ fromAccountId: popular, toAccountId: tpago, amountMinor: '150000' });

    expect(res.statusCode).toBe(201);
    const after = await s.byKey();
    expect(after.Popular!.balanceMinor).toBe('350000');
    expect(after.tPago!.balanceMinor).toBe('150000');
  });

  it('refuses a category, so a transfer can never hide income or spending', async () => {
    const s = await setup();
    for (const [from, to] of [
      ['bank', 'food'],
      ['salary', 'bank'],
    ] as const) {
      const res = await s.transfer({ fromAccountId: s.ids[from], toAccountId: s.ids[to], amountMinor: '100' });
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe('account_not_money');
    }
    expect(await t.db.select().from(journalEntries)).toHaveLength(0);
  });

  it('refuses moving money to the same account', async () => {
    const s = await setup();
    const res = await s.transfer({ fromAccountId: s.ids.bank, toAccountId: s.ids.bank, amountMinor: '100' });
    expect(res.json().error.code).toBe('transfer_same_account');
  });

  it('refuses an archived account', async () => {
    const s = await setup();
    await request('POST', `/v1/spaces/${s.space}/accounts/${s.ids.savings}/archive`, undefined, s.cookie);
    const res = await s.transfer({ fromAccountId: s.ids.bank, toAccountId: s.ids.savings, amountMinor: '100' });
    expect(res.json().error.code).toBe('account_not_postable');
  });

  it('refuses an account of another space', async () => {
    const s = await setup();
    const other = await setup('luis@example.com');
    const res = await s.transfer({ fromAccountId: s.ids.bank, toAccountId: other.ids.savings, amountMinor: '100' });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('account_not_found');
  });

  it.each([
    ['contributor', 201],
    ['viewer', 403],
    ['professional', 403],
  ] as const)('a %s may transfer: %s', async (role, status) => {
    const s = await setup();
    const colmado = (await request('POST', '/v1/spaces', { kind: 'business', name: 'Colmado' }, s.cookie)).json().space.id;
    const chart = (await request('GET', `/v1/spaces/${colmado}/accounts`, undefined, s.cookie)).json().accounts as Acc[];
    const id = (k: string) => chart.find((a) => a.templateKey === k)!.id;
    const luis = await signedIn('luis@example.com');
    const [user] = await t.db.select().from(users).where(eq(users.email, 'luis@example.com'));
    await t.db.insert(memberships).values({ spaceId: colmado, userId: user!.id, role: role as Role });

    const res = await s.transfer({ fromAccountId: id('cash_register'), toAccountId: id('bank'), amountMinor: '100' }, freshKey(), luis, colmado);

    expect(res.statusCode).toBe(status);
  });

  it('is idempotent, and a reused key with another amount is refused', async () => {
    const s = await setup();
    const body = { fromAccountId: s.ids.bank, toAccountId: s.ids.savings, amountMinor: '800000' };
    const first = await s.transfer(body, 'transfer-once-0001');
    const replay = await s.transfer(body, 'transfer-once-0001');
    expect(replay.json()).toEqual(first.json());
    const reused = await s.transfer({ ...body, amountMinor: '1' }, 'transfer-once-0001');
    expect(reused.statusCode).toBe(409);
    expect(await t.db.select().from(journalEntries)).toHaveLength(1);
  });

  it('reversing a transfer moves the money back, and is itself a transfer', async () => {
    const s = await setup();
    await fund(s, 'bank', '1000000');
    const id = (await s.transfer({ fromAccountId: s.ids.bank, toAccountId: s.ids.savings, amountMinor: '800000' })).json().entry.id;

    const res = await request('POST', `/v1/spaces/${s.space}/entries/${id}/reversal`, { reason: 'wrong_account' }, s.cookie, freshKey());

    expect(res.json().entry).toMatchObject({ isTransfer: true, reversesEntryId: id });
    const after = await s.byKey();
    expect(after.bank!.balanceMinor).toBe('1000000');
    expect(after.savings!.balanceMinor).toBe('0');
  });
});

describe('INV-06 property: a transfer changes neither income, expense nor net worth', () => {
  it('across 30 random transfers among every kind of money account', async () => {
    const s = await setup();
    await fund(s, 'bank', '50000000');
    const extra = [];
    for (const kind of ['debit_card', 'prepaid', 'payment']) {
      extra.push(
        (await request('POST', `/v1/spaces/${s.space}/accounts`, { kind, name: `Mi ${kind}` }, s.cookie, freshKey())).json().account.id,
      );
    }
    const money = [s.ids.cash, s.ids.bank, s.ids.savings, s.ids.credit_card, ...extra] as string[];
    const before = await s.figures();

    let seed = 20261102;
    const next = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 2 ** 32;
    };
    for (let i = 0; i < 30; i++) {
      const from = money[Math.floor(next() * money.length)]!;
      let to = money[Math.floor(next() * money.length)]!;
      if (to === from) to = money[(money.indexOf(from) + 1) % money.length]!;
      const amount = String(1 + Math.floor(next() * 2_000_000));
      const res = await s.transfer({ fromAccountId: from, toAccountId: to, amountMinor: amount });
      expect(res.statusCode, `case ${i}: ${res.body}`).toBe(201);
    }

    expect(await s.figures()).toEqual(before);
  });
});

describe('the database guards the shape of a transfer', () => {
  it('a "transfer" that touches a category is refused at commit', async () => {
    const s = await setup();
    const [user] = await t.db.select().from(users);
    const code = await t.db
      .transaction(async (tx) => {
        const [e] = await tx
          .insert(journalEntries)
          .values({
            spaceId: s.space,
            entryDate: '2026-11-02',
            description: 'Disfrazado',
            currency: 'DOP',
            source: 'manual',
            idempotencyKey: 'direct-transfer-1',
            requestHash: 'x',
            actorUserId: user!.id,
            isTransfer: true,
          })
          .returning();
        await tx.insert(journalLines).values([
          { entryId: e!.id, lineNo: 1, accountId: s.ids.food!, direction: 'debit', amountMinor: 100n },
          { entryId: e!.id, lineNo: 2, accountId: s.ids.bank!, direction: 'credit', amountMinor: 100n },
        ]);
      })
      .then(
        () => null,
        // Refused at commit, the error arrives unwrapped; refused mid-query, Drizzle wraps it in `cause`.
        (e: { cause?: { code?: string }; code?: string }) => e.cause?.code ?? e.code,
      );
    expect(code).toBe('UF007');
  });
});
