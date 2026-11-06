import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { accessAudit, Role, users } from '../src/db/schema';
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
const freshKey = () => `sharing-test-${++keys}-0000`;

function request(method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown, cookie?: string, key?: string) {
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

type Acc = { id: string; templateKey: string | null; name: string | null; moneyKind: string | null; visibility: string; ownerUserId: string | null; sharedWith: string[] | null; balanceMinor: string };

/** Ana organises a household; Luis and Marta join it. */
async function household(role: Role = 'contributor') {
  const ana = await signedIn('ana@example.com');
  const luis = await signedIn('luis@example.com');
  const marta = await signedIn('marta@example.com');
  const casa: string = (await request('POST', '/v1/spaces', { kind: 'household', name: 'Casa' }, ana)).json().space.id;
  await join(ana, casa, 'luis@example.com', role, luis);
  await join(ana, casa, 'marta@example.com', 'contributor', marta);
  const list = async (who: string): Promise<Acc[]> => (await request('GET', `/v1/spaces/${casa}/accounts`, undefined, who)).json().accounts;
  const ids = Object.fromEntries((await list(ana)).filter((a) => a.templateKey).map((a) => [a.templateKey, a.id])) as Record<string, string>;
  const idOf = async (email: string) => (await t.db.select().from(users).where(eq(users.email, email)))[0]!.id;
  const share = (who: string, accountId: string, body: Record<string, unknown>) => request('PUT', `/v1/spaces/${casa}/accounts/${accountId}/sharing`, body, who);
  const post = (who: string, lines: [string, 'debit' | 'credit', string][]) =>
    request(
      'POST',
      `/v1/spaces/${casa}/entries`,
      { date: '2026-11-10', description: 'Movimiento', lines: lines.map(([accountId, direction, amountMinor]) => ({ accountId, direction, amountMinor })) },
      who,
      freshKey(),
    );
  const netWorth = async (who: string) => (await request('GET', `/v1/spaces/${casa}/net-worth`, undefined, who)).json().netWorthMinor as string;
  const sees = async (who: string, accountId: string) => (await request('GET', `/v1/spaces/${casa}/accounts/${accountId}/lines`, undefined, who)).statusCode === 200;
  return { ana, luis, marta, casa, list, ids, share, post, netWorth, sees, luisId: await idOf('luis@example.com'), martaId: await idOf('marta@example.com'), anaId: await idOf('ana@example.com') };
}

describe('US-034 each member chooses which of their accounts are shared', () => {
  it('shared with named members: they read it and its entries; no one else does; it is not the household\u2019s', async () => {
    const h = await household();
    await h.post(h.ana, [[h.ids.household_bank!, 'debit', '3000000'], [h.ids.opening_balance!, 'credit', '3000000']]);
    const before = await h.netWorth(h.luis);
    const res = await h.share(h.ana, h.ids.household_bank!, { visibility: 'selected', memberIds: [h.luisId] });
    expect(res.statusCode).toBe(200);
    expect(res.json().account).toMatchObject({ visibility: 'selected', sharedWith: [h.luisId], balanceMinor: '3000000' });
    expect(await h.sees(h.luis, h.ids.household_bank!)).toBe(true);
    expect((await h.list(h.luis)).find((a) => a.id === h.ids.household_bank)).toMatchObject({ balanceMinor: '3000000', sharedWith: null });
    // Any member can see whom they could share with — the others, not themselves.
    const candidates = (await request('GET', `/v1/spaces/${h.casa}/share-with`, undefined, h.marta)).json().members;
    expect(candidates.map((c: { email: string }) => c.email)).toEqual(['ana@example.com', 'luis@example.com']);
    expect(await h.sees(h.marta, h.ids.household_bank!)).toBe(false);
    // Shared with two people is not shared with the household: its figures do not count it (FR-072).
    expect(await h.netWorth(h.luis)).toBe(before);
    expect(await h.netWorth(h.ana)).toBe(before);
  });

  it('household-wide: every member reads it and the household\u2019s figures count it; back to private, it is gone again', async () => {
    const h = await household();
    await h.post(h.ana, [[h.ids.household_bank!, 'debit', '3000000'], [h.ids.opening_balance!, 'credit', '3000000']]);
    expect(await h.netWorth(h.marta)).toBe('0');
    expect((await h.share(h.ana, h.ids.household_bank!, { visibility: 'space' })).json().account).toMatchObject({ visibility: 'space', sharedWith: [] });
    expect(await h.sees(h.marta, h.ids.household_bank!)).toBe(true);
    expect(await h.netWorth(h.marta)).toBe('3000000');
    // Marta records the household's electricity from it.
    expect((await h.post(h.marta, [[h.ids.utilities!, 'debit', '250000'], [h.ids.household_bank!, 'credit', '250000']])).statusCode).toBe(201);
    expect(await h.netWorth(h.ana)).toBe('2750000');
    // Ana takes it back: no one else reads it, and the household's figures no longer count it.
    expect((await h.share(h.ana, h.ids.household_bank!, { visibility: 'private' })).statusCode).toBe(200);
    expect(await h.sees(h.marta, h.ids.household_bank!)).toBe(false);
    expect(await h.sees(h.luis, h.ids.household_bank!)).toBe(false);
    expect(await h.netWorth(h.marta)).toBe('0');
  });

  it('only the account\u2019s owner decides — not the household\u2019s owner or an administrator', async () => {
    const h = await household('administrator');
    const luisWallet = (await request('POST', `/v1/spaces/${h.casa}/accounts`, { kind: 'cash', name: 'Cartera de Luis' }, h.luis, freshKey())).json().account;
    // Ana owns the household but cannot even see Luis's wallet: refused as not found, and recorded.
    const anaTry = await h.share(h.ana, luisWallet.id, { visibility: 'space' });
    expect(anaTry.statusCode).toBe(404);
    expect(await t.db.select().from(accessAudit)).toEqual([expect.objectContaining({ userId: h.anaId, targetId: luisWallet.id, action: 'share' })]);
    // Once Ana shares her bank household-wide, Luis — an administrator — reads it, but cannot change who sees it.
    await h.share(h.ana, h.ids.household_bank!, { visibility: 'space' });
    const luisTry = await h.share(h.luis, h.ids.household_bank!, { visibility: 'private' });
    expect(luisTry.statusCode).toBe(403);
    expect(luisTry.json().error.code).toBe('not_account_owner');
    expect((await h.list(h.luis)).find((a) => a.id === h.ids.household_bank)?.sharedWith).toBeNull();
  });

  it('names only members of this household, and at least one', async () => {
    const h = await household();
    expect((await h.share(h.ana, h.ids.household_bank!, { visibility: 'selected', memberIds: [] })).json().error.code).toBe('members_required');
    expect((await h.share(h.ana, h.ids.household_bank!, { visibility: 'selected' })).json().error.code).toBe('members_required');
    await signedIn('pedro@example.com');
    const pedro = (await t.db.select().from(users).where(eq(users.email, 'pedro@example.com')))[0]!.id;
    const res = await h.share(h.ana, h.ids.household_bank!, { visibility: 'selected', memberIds: [h.luisId, pedro] });
    expect(res.json().error).toMatchObject({ code: 'not_a_member', details: { userIds: [pedro] } });
    expect((await h.share(h.ana, h.ids.household_bank!, { visibility: 'space', memberIds: [h.luisId] })).statusCode).toBe(400);
    expect((await h.share(h.ana, h.ids.food!, { visibility: 'private' })).json().error.code).toBe('not_money_account');
  });

  it('is a household matter: a business account is not shared this way', async () => {
    const h = await household();
    const colmado: string = (await request('POST', '/v1/spaces', { kind: 'business', name: 'Colmado' }, h.ana)).json().space.id;
    const bank = (await request('GET', `/v1/spaces/${colmado}/accounts`, undefined, h.ana)).json().accounts.find((a: Acc) => a.templateKey === 'bank');
    expect((await request('PUT', `/v1/spaces/${colmado}/accounts/${bank.id}/sharing`, { visibility: 'private' }, h.ana)).json().error.code).toBe('sharing_household_only');
  });

  it('who shares what with whom is private too: a member sees only the shares that name them', async () => {
    const h = await household();
    await h.share(h.ana, h.ids.household_bank!, { visibility: 'selected', memberIds: [h.luisId] });
    const asApp = async (userId: string, query: string) => {
      await t.pg.exec(`set role ufe_app; select set_config('app.user_id', '${userId}', false);`);
      try {
        return (await t.pg.query(query)).rows;
      } finally {
        await t.pg.exec(`reset role; select set_config('app.user_id', '', false);`);
      }
    };
    expect(await asApp(h.martaId, 'select * from account_shares')).toEqual([]);
    expect(await asApp(h.luisId, 'select user_id from account_shares')).toEqual([{ user_id: h.luisId }]);
    expect(await asApp(h.anaId, 'select user_id from account_shares')).toEqual([{ user_id: h.luisId }]);
    // A member cannot hand themselves a share of an account that is not theirs.
    await expect(asApp(h.martaId, `insert into account_shares (account_id, user_id, shared_by_user_id) values ('${h.ids.household_bank}', '${h.martaId}', '${h.martaId}')`)).rejects.toThrow();
  });
});
