import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { accessAudit, accounts, Role, users } from '../src/db/schema';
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
const freshKey = () => `privacy-test-${++keys}-0000`;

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

async function join(ownerCookie: string, spaceId: string, email: string, role: Role, memberCookie: string) {
  await request('POST', `/v1/spaces/${spaceId}/invitations`, { email, role }, ownerCookie);
  const job = t.mail.jobs.at(-1);
  if (job?.kind !== 'space-invitation') throw new Error('no invitation email');
  const res = await request('POST', '/v1/invitations/accept', { token: new URL(job.acceptUrl).searchParams.get('token') }, memberCookie);
  if (res.statusCode !== 200) throw new Error(`accept failed: ${res.body}`);
}

type Acc = { id: string; templateKey: string | null; name: string | null; moneyKind: string | null; visibility: string; ownerUserId: string | null; balanceMinor: string; isGroup: boolean };

/** Ana organises a household; Luis joins it with `role`. */
async function household(role: Role = 'contributor') {
  const ana = await signedIn('ana@example.com');
  const luis = await signedIn('luis@example.com');
  const casa: string = (await request('POST', '/v1/spaces', { kind: 'household', name: 'Casa' }, ana)).json().space.id;
  await join(ana, casa, 'luis@example.com', role, luis);
  const list = async (who: string): Promise<Acc[]> => (await request('GET', `/v1/spaces/${casa}/accounts`, undefined, who)).json().accounts;
  const ids = Object.fromEntries((await list(ana)).filter((a) => a.templateKey).map((a) => [a.templateKey, a.id])) as Record<string, string>;
  const post = (who: string, lines: [string, 'debit' | 'credit', string][], date = '2026-11-10') =>
    request(
      'POST',
      `/v1/spaces/${casa}/entries`,
      { date, description: 'Movimiento', lines: lines.map(([accountId, direction, amountMinor]) => ({ accountId, direction, amountMinor })) },
      who,
      freshKey(),
    );
  const account = async (who: string, body: Record<string, unknown>) => {
    const res = await request('POST', `/v1/spaces/${casa}/accounts`, body, who, freshKey());
    if (res.statusCode !== 201) throw new Error(res.body);
    return res.json().account as Acc;
  };
  const [luisUser] = await t.db.select().from(users).where(eq(users.email, 'luis@example.com'));
  return { ana, luis, casa, list, ids, post, account, luisId: luisUser!.id };
}

/** Until US-034 lets a member share from the app, a test shares by setting the class directly. */
const share = (accountId: string) => t.db.update(accounts).set({ visibility: 'space' }).where(eq(accounts.id, accountId));

describe('US-033 a household where nothing is visible by default', () => {
  it('AC-07.1: when a second member joins, no money account is shared until its owner shares one', async () => {
    const h = await household();
    const mine = await h.account(h.ana, { kind: 'savings', name: 'Ahorro de Ana' });
    expect(mine).toMatchObject({ visibility: 'private' });
    // Ana sees her own money; Luis sees the household's categories and no money at all.
    expect((await h.list(h.ana)).filter((a) => a.moneyKind).map((a) => a.name ?? a.templateKey).sort()).toEqual(['Ahorro de Ana', 'cash', 'household_bank']);
    const seen = await h.list(h.luis);
    expect(seen.filter((a) => a.moneyKind)).toEqual([]);
    expect(seen.map((a) => a.templateKey)).toContain('food');
    // Once Ana shares the household bank, Luis sees it — and only it.
    await share(h.ids.household_bank!);
    expect((await h.list(h.luis)).filter((a) => a.moneyKind).map((a) => a.templateKey)).toEqual(['household_bank']);
  });

  it('each member reads their own private account; to everyone else its entries do not exist', async () => {
    const h = await household();
    const wallet = await h.account(h.luis, { kind: 'cash', name: 'Cartera de Luis', openingBalanceMinor: '500000' });
    const spend = await h.post(h.luis, [[h.ids.food!, 'debit', '120000'], [wallet.id, 'credit', '120000']]);
    expect(spend.statusCode).toBe(201);
    const entryId = spend.json().entry.id;
    expect((await request('GET', `/v1/spaces/${h.casa}/accounts/${wallet.id}/lines`, undefined, h.luis)).statusCode).toBe(200);
    expect((await request('GET', `/v1/spaces/${h.casa}/entries/${entryId}`, undefined, h.luis)).statusCode).toBe(200);
    // Ana owns the household, and still cannot read it (FR-071) — not the account, the entry, or the
    // household category's side of it.
    expect((await request('GET', `/v1/spaces/${h.casa}/accounts/${wallet.id}/lines`, undefined, h.ana)).statusCode).toBe(404);
    expect((await request('GET', `/v1/spaces/${h.casa}/entries/${entryId}`, undefined, h.ana)).statusCode).toBe(404);
    const entries = (await request('GET', `/v1/spaces/${h.casa}/entries`, undefined, h.ana)).json().entries as { id: string }[];
    expect(entries.map((e) => e.id)).not.toContain(entryId);
    const food = await request('GET', `/v1/spaces/${h.casa}/accounts/${h.ids.food}/lines`, undefined, h.ana);
    expect(food.json().lines).toEqual([]);
    // Nor can she post to it.
    const into = await h.post(h.ana, [[wallet.id, 'debit', '1000'], [h.ids.opening_balance!, 'credit', '1000']]);
    expect(into.statusCode).toBe(400);
    expect(into.json().error.code).toBe('account_not_found');
  });

  it('AC-07.2: when a private balance changes, every household figure is byte-identical — for every member', async () => {
    const h = await household();
    await share(h.ids.household_bank!);
    await h.post(h.ana, [[h.ids.household_bank!, 'debit', '3000000'], [h.ids.opening_balance!, 'credit', '3000000']], '2026-11-01');
    await h.post(h.ana, [[h.ids.utilities!, 'debit', '250000'], [h.ids.household_bank!, 'credit', '250000']]);
    const mine = await h.account(h.ana, { kind: 'savings', name: 'Ahorro de Ana' });
    const sharedOnly = (list: Acc[]) => list.filter((a) => a.visibility === 'space');
    const figures = async (who: string) => ({
      available: (await request('GET', `/v1/spaces/${h.casa}/available-money?horizon=month`, undefined, who)).body,
      netWorth: (await request('GET', `/v1/spaces/${h.casa}/net-worth`, undefined, who)).body,
      spending: (await request('GET', `/v1/spaces/${h.casa}/spending/by-category?month=2026-11`, undefined, who)).body,
      budgets: (await request('GET', `/v1/spaces/${h.casa}/budgets?month=2026-11`, undefined, who)).body,
      income: (await request('GET', `/v1/spaces/${h.casa}/income/months`, undefined, who)).body,
      accounts: JSON.stringify(sharedOnly(await h.list(who))),
      food: (await request('GET', `/v1/spaces/${h.casa}/accounts/${h.ids.food}/lines`, undefined, who)).body,
    });
    const before = { ana: await figures(h.ana), luis: await figures(h.luis) };
    // Ana's private money moves: income into it, a purchase out of it into a household category.
    expect((await h.post(h.ana, [[mine.id, 'debit', '4500000'], [h.ids.other_income!, 'credit', '4500000']])).statusCode).toBe(201);
    expect((await h.post(h.ana, [[h.ids.food!, 'debit', '80000'], [mine.id, 'credit', '80000']])).statusCode).toBe(201);
    const after = { ana: await figures(h.ana), luis: await figures(h.luis) };
    expect(after).toEqual(before);
    // The figures are not empty: the shared bank and its bill are in them.
    expect(JSON.parse(before.luis.netWorth).netWorthMinor).toBe('2750000');
    // Ana still sees her own account move.
    expect((await h.list(h.ana)).find((a) => a.id === mine.id)!.balanceMinor).toBe('4420000');
  });

  it('AC-07.8: an administrator asking for a private account is refused, and the refusal is recorded', async () => {
    const h = await household('administrator');
    const mine = await h.account(h.ana, { kind: 'bank', name: 'Cuenta de Ana' });
    const res = await request('GET', `/v1/spaces/${h.casa}/accounts/${mine.id}/lines`, undefined, h.luis);
    // The same answer as for an account that does not exist: nothing is revealed.
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('account_not_found');
    await request('POST', `/v1/spaces/${h.casa}/accounts/${mine.id}/archive`, {}, h.luis);
    const audit = await t.db.select().from(accessAudit);
    expect(audit).toEqual([
      expect.objectContaining({ userId: h.luisId, spaceId: h.casa, targetKind: 'account', targetId: mine.id, action: 'read', outcome: 'refused' }),
      expect.objectContaining({ targetId: mine.id, action: 'archive' }),
    ]);
    // An id that does not exist is just not found; nothing is recorded for it.
    await request('GET', `/v1/spaces/${h.casa}/accounts/00000000-0000-4000-8000-000000000000/lines`, undefined, h.luis);
    expect(await t.db.select().from(accessAudit)).toHaveLength(2);
    // The record cannot be rewritten.
    const code = await t.db
      .update(accessAudit)
      .set({ action: 'nada' })
      .then(
        () => null,
        (e: { code?: string; cause?: { code?: string } }) => e.cause?.code ?? e.code,
      );
    expect(code).toBe('UF002');
  });

  it('FR-071: the database itself refuses — a query run as the app, as another member, finds nothing', async () => {
    const h = await household('administrator');
    const mine = await h.account(h.ana, { kind: 'bank', name: 'Cuenta de Ana', openingBalanceMinor: '100000' });
    const asApp = async (userId: string, query: string) => {
      await t.pg.exec(`set role ufe_app; select set_config('app.user_id', '${userId}', false);`);
      try {
        return (await t.pg.query(query)).rows;
      } finally {
        await t.pg.exec(`reset role; select set_config('app.user_id', '', false);`);
      }
    };
    expect(await asApp(h.luisId, `select id from accounts where id = '${mine.id}'`)).toEqual([]);
    expect(await asApp(h.luisId, `select l.id from journal_lines l where l.account_id = '${mine.id}'`)).toEqual([]);
    expect(await asApp(h.luisId, `update accounts set name = 'mía' where id = '${mine.id}' returning id`)).toEqual([]);
    expect(await asApp('', `select id from accounts where id = '${mine.id}'`)).toEqual([]);
  });

  it('a household goal cannot rest on one member’s private balance', async () => {
    const h = await household();
    const mine = await h.account(h.ana, { kind: 'savings', name: 'Ahorro de Ana' });
    const res = await request('POST', `/v1/spaces/${h.casa}/goals`, { name: 'Vacaciones', targetMinor: '100000', targetDate: '2027-06-30', linkedAccountId: mine.id }, h.ana, freshKey());
    expect(res.json().error.code).toBe('account_private');
  });

});
