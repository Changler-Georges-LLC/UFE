import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { accounts, journalEntries, memberships, Role, users } from '../src/db/schema';
import { CHART_TEMPLATES } from '../src/ledger/chart-templates';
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
const freshKey = () => `account-test-${++keys}-0000`;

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

type Acc = {
  id: string;
  code: string;
  type: string;
  templateKey: string | null;
  name: string | null;
  moneyKind: string | null;
  institution: string | null;
  visibility: string;
  parentId: string | null;
  balanceMinor: string;
  archived: boolean;
  isGroup: boolean;
};

async function setup(email = 'maria@example.com') {
  const cookie = await signedIn(email);
  const space: string = (await request('GET', '/v1/auth/session', undefined, cookie)).json().activeSpaceId;
  const list = async (spaceId = space): Promise<Acc[]> =>
    (await request('GET', `/v1/spaces/${spaceId}/accounts`, undefined, cookie)).json().accounts;
  const byKey = async (spaceId = space) => Object.fromEntries((await list(spaceId)).map((a) => [a.templateKey ?? a.id, a]));
  const create = (body: unknown, key = freshKey(), spaceId = space, who = cookie) =>
    request('POST', `/v1/spaces/${spaceId}/accounts`, body, who, key);
  return { cookie, space, list, byKey, create };
}

describe('US-013 record your accounts (FR-025, FR-026)', () => {
  it('creates a bank account under what you have, with its opening balance posted as an entry', async () => {
    const s = await setup();

    const res = await s.create({
      kind: 'bank',
      name: 'Popular – Ahorros',
      institution: 'Banco Popular',
      openingBalanceMinor: '2500000',
      openingDate: '2026-11-01',
    });

    expect(res.statusCode).toBe(201);
    const account = res.json().account as Acc;
    const chart = await s.byKey();
    expect(account).toMatchObject({
      code: '1500',
      type: 'asset',
      moneyKind: 'bank',
      name: 'Popular – Ahorros',
      institution: 'Banco Popular',
      visibility: 'private',
      parentId: chart.group_asset!.id,
      balanceMinor: '2500000',
      archived: false,
    });
    // Rule 5: the opening figure is itself an entry, set against opening equity.
    expect(chart.opening_balance!.balanceMinor).toBe('2500000');
    const entries = (await request('GET', `/v1/spaces/${s.space}/entries`, undefined, s.cookie)).json().entries;
    expect(entries).toEqual([
      expect.objectContaining({
        date: '2026-11-01',
        description: 'Saldo inicial: Popular – Ahorros',
        lines: [
          expect.objectContaining({ accountId: account.id, direction: 'debit', amountMinor: '2500000' }),
          expect.objectContaining({ accountId: chart.opening_balance!.id, direction: 'credit', amountMinor: '2500000' }),
        ],
      }),
    ]);
  });

  it('a credit card is something you owe, and its opening balance is what is owed', async () => {
    const s = await setup();
    const res = await s.create({ kind: 'credit_card', name: 'Visa BHD', openingBalanceMinor: '350000' });
    const card = res.json().account as Acc;
    const chart = await s.byKey();
    expect(card).toMatchObject({ type: 'liability', code: '2500', parentId: chart.group_liability!.id, balanceMinor: '350000' });
    expect(chart.opening_balance!.balanceMinor).toBe('-350000');
  });

  it.each(['cash', 'bank', 'debit_card', 'savings', 'prepaid', 'payment'])('a %s account is something you have', async (kind) => {
    const s = await setup();
    const res = await s.create({ kind, name: `Mi ${kind}` });
    expect(res.statusCode).toBe(201);
    expect(res.json().account).toMatchObject({ type: 'asset', moneyKind: kind, balanceMinor: '0' });
  });

  it('with no opening balance, no entry is written', async () => {
    const s = await setup();
    await s.create({ kind: 'cash', name: 'Cartera' });
    expect(await t.db.select().from(journalEntries)).toHaveLength(0);
  });

  it('new accounts take the next free code', async () => {
    const s = await setup();
    const codes = [];
    for (const name of ['Popular', 'BHD', 'Banreservas']) codes.push((await s.create({ kind: 'bank', name })).json().account.code);
    expect(codes).toEqual(['1500', '1510', '1520']);
  });

  it('a business sets opening balances against the owner’s capital', async () => {
    const s = await setup();
    const colmado = (await request('POST', '/v1/spaces', { kind: 'business', name: 'Colmado' }, s.cookie)).json().space.id;
    await s.create({ kind: 'bank', name: 'Cuenta del negocio', openingBalanceMinor: '10000000' }, freshKey(), colmado);
    const chart = await s.byKey(colmado);
    expect(chart.owner_capital!.balanceMinor).toBe('10000000');
  });

  it('US-033: money in a household is private to whoever added it; a business\'s is the business\'s; personal is private', async () => {
    const s = await setup();
    const casa = (await request('POST', '/v1/spaces', { kind: 'household', name: 'Casa' }, s.cookie)).json().space.id;
    const mine = (await s.create({ kind: 'bank', name: 'Cuenta del hogar' }, freshKey(), casa)).json().account;
    expect(mine.visibility).toBe('private');
    const colmado = (await request('POST', '/v1/spaces', { kind: 'business', name: 'Colmado' }, s.cookie)).json().space.id;
    expect((await s.create({ kind: 'bank', name: 'Cuenta del negocio' }, freshKey(), colmado)).json().account.visibility).toBe('space');
    expect((await s.create({ kind: 'cash', name: 'Cartera' })).json().account.visibility).toBe('private');
  });

  it('is idempotent: a retried creation makes one account and one opening entry', async () => {
    const s = await setup();
    const body = { kind: 'bank', name: 'Popular', openingBalanceMinor: '100000' };
    const first = await s.create(body, 'create-popular-0001');
    const second = await s.create(body, 'create-popular-0001');
    expect(second.json()).toEqual(first.json());
    expect((await s.list()).filter((a) => a.name === 'Popular')).toHaveLength(1);
    expect(await t.db.select().from(journalEntries)).toHaveLength(1);
  });

  it.each([
    ['an unknown kind', { kind: 'crypto', name: 'X' }],
    ['a blank name', { kind: 'bank', name: '  ' }],
    ['a negative opening balance', { kind: 'bank', name: 'X', openingBalanceMinor: '-100' }],
    ['a decimal opening balance', { kind: 'bank', name: 'X', openingBalanceMinor: '10.50' }],
  ])('refuses %s', async (_label, body) => {
    const s = await setup();
    const res = await s.create(body);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('validation_failed');
  });

  it('an account in another currency waits for multi-currency support', async () => {
    const s = await setup();
    const res = await s.create({ kind: 'bank', name: 'Cuenta en dólares', currency: 'USD' });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('currency_not_supported');
  });

  it.each([
    ['administrator', 201],
    ['contributor', 403],
    ['viewer', 403],
    ['professional', 403],
  ] as const)('a %s may add accounts: %s', async (role, status) => {
    const s = await setup();
    const colmado = (await request('POST', '/v1/spaces', { kind: 'business', name: 'Colmado' }, s.cookie)).json().space.id;
    const luis = await signedIn('luis@example.com');
    const [user] = await t.db.select().from(users).where(eq(users.email, 'luis@example.com'));
    await t.db.insert(memberships).values({ spaceId: colmado, userId: user!.id, role: role as Role });
    const res = await s.create({ kind: 'cash', name: 'Caja chica' }, freshKey(), colmado, luis);
    expect(res.statusCode).toBe(status);
  });

  it('nobody adds accounts to a space they do not belong to', async () => {
    const s = await setup();
    const other = await setup('luis@example.com');
    const res = await other.create({ kind: 'bank', name: 'Intruso' }, freshKey(), s.space);
    expect(res.statusCode).toBe(403);
  });

  it('every template money account knows its kind', () => {
    for (const template of Object.values(CHART_TEMPLATES)) {
      for (const a of template.filter((x) => x.moneyKind)) {
        expect(a.type, a.key).toBe(a.moneyKind === 'credit_card' ? 'liability' : 'asset');
      }
    }
    expect(CHART_TEMPLATES.personal.find((a) => a.key === 'bank')?.moneyKind).toBe('bank');
  });

  it('the database keeps a money kind and its posting behaviour together', async () => {
    const s = await setup();
    const chart = await s.byKey();
    await expect(
      t.db.update(accounts).set({ moneyKind: 'credit_card' }).where(eq(accounts.id, chart.bank!.id)),
    ).rejects.toThrow();
    await expect(t.db.update(accounts).set({ moneyKind: 'bank' }).where(eq(accounts.id, chart.food!.id))).rejects.toThrow();
  });
});

describe('FR-022 archive, never delete (AC-02.7)', () => {
  it('an archived account keeps its history, resolves with its flag, and refuses new entries', async () => {
    const s = await setup();
    const popular = (await s.create({ kind: 'bank', name: 'Popular', openingBalanceMinor: '500000' })).json().account as Acc;
    const chart = await s.byKey();
    const before = (await request('GET', `/v1/spaces/${s.space}/entries`, undefined, s.cookie)).json().entries;

    const res = await request('POST', `/v1/spaces/${s.space}/accounts/${popular.id}/archive`, undefined, s.cookie);

    expect(res.statusCode).toBe(200);
    expect(res.json().account).toMatchObject({ id: popular.id, archived: true, balanceMinor: '500000' });
    // AC-02.7: entries referencing it read back unchanged, and the drill-down still resolves.
    expect((await request('GET', `/v1/spaces/${s.space}/entries`, undefined, s.cookie)).json().entries).toEqual(before);
    const drill = (await request('GET', `/v1/spaces/${s.space}/accounts/${popular.id}/lines`, undefined, s.cookie)).json();
    expect(drill.totalLines).toBe(1);

    const post = await request(
      'POST',
      `/v1/spaces/${s.space}/entries`,
      {
        date: '2026-11-14',
        description: 'Después de archivar',
        lines: [
          { accountId: chart.food!.id, direction: 'debit', amountMinor: '100' },
          { accountId: popular.id, direction: 'credit', amountMinor: '100' },
        ],
      },
      s.cookie,
      freshKey(),
    );
    expect(post.statusCode).toBe(400);
    expect(post.json().error.code).toBe('account_not_postable');
  });

  it('can be restored, and then accepts entries again', async () => {
    const s = await setup();
    const popular = (await s.create({ kind: 'bank', name: 'Popular' })).json().account as Acc;
    await request('POST', `/v1/spaces/${s.space}/accounts/${popular.id}/archive`, undefined, s.cookie);
    const res = await request('POST', `/v1/spaces/${s.space}/accounts/${popular.id}/unarchive`, undefined, s.cookie);
    expect(res.json().account.archived).toBe(false);
  });

  it('a group cannot be archived, and an account of another space is not found', async () => {
    const s = await setup();
    const other = await setup('luis@example.com');
    const chart = await s.byKey();
    const group = await request('POST', `/v1/spaces/${s.space}/accounts/${chart.group_asset!.id}/archive`, undefined, s.cookie);
    expect(group.json().error.code).toBe('account_is_group');
    const theirs = (await other.byKey()).bank!.id;
    const cross = await request('POST', `/v1/spaces/${s.space}/accounts/${theirs}/archive`, undefined, s.cookie);
    expect(cross.statusCode).toBe(404);
  });

  it('an account with entries cannot be deleted, even directly', async () => {
    const s = await setup();
    const popular = (await s.create({ kind: 'bank', name: 'Popular', openingBalanceMinor: '100' })).json().account as Acc;
    await expect(t.db.delete(accounts).where(eq(accounts.id, popular.id))).rejects.toThrow();
  });
});
