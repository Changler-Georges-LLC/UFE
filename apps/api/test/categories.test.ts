import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { accounts, incomeRules } from '../src/db/schema';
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
const freshKey = () => `category-test-${++keys}-0000`;

function request(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown, cookie?: string, key?: string) {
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

type View = { id: string; code: string; type: string; name: string | null; templateKey: string | null; archived: boolean; mergedIntoId: string | null; parentId: string };

async function setup(email = 'elena@example.com') {
  const cookie = await signedIn(email);
  const space: string = (await request('GET', '/v1/auth/session', undefined, cookie)).json().activeSpaceId;
  const list = async () => (await request('GET', `/v1/spaces/${space}/accounts`, undefined, cookie)).json().accounts as View[];
  const ids = Object.fromEntries((await list()).map((a) => [a.templateKey, a.id]));
  const create = (type: string, name: string, key = freshKey()) => request('POST', `/v1/spaces/${space}/categories`, { type, name }, cookie, key);
  const spend = async (categoryId: string, amountMinor: string) => {
    const res = await request(
      'POST',
      `/v1/spaces/${space}/spending`,
      { spentOn: '2026-11-10', paymentAccountId: ids.bank, totalMinor: amountMinor, lines: [{ categoryAccountId: categoryId, weight: 1 }] },
      cookie,
      freshKey(),
    );
    return res;
  };
  const month = async () => (await request('GET', `/v1/spaces/${space}/spending/by-category?month=2026-11`, undefined, cookie)).json();
  const merge = (from: string, into: string) => request('POST', `/v1/spaces/${space}/categories/${from}/merge`, { intoId: into }, cookie);
  const remove = (id: string) => request('DELETE', `/v1/spaces/${space}/categories/${id}`, undefined, cookie);
  return { cookie, space, ids, list, create, spend, month, merge, remove };
}

describe('DEV-027 categories of your own', () => {
  it('adds a spending or income category after the template’s codes, ready to use', async () => {
    const s = await setup();
    const pets = await s.create('expense', 'Mascotas');
    expect(pets.statusCode).toBe(201);
    expect(pets.json().account).toMatchObject({ code: '5960', type: 'expense', name: 'Mascotas', templateKey: null, archived: false, mergedIntoId: null });
    expect(pets.json().account.parentId).toBe(s.ids.group_expense);
    const rent = (await s.create('income', 'Alquiler cobrado')).json().account;
    expect(rent).toMatchObject({ code: '4910', type: 'income' });
    expect((await s.spend(pets.json().account.id, '250000')).statusCode).toBe(201);
  });

  it('the same key replays; a live name of the same kind cannot be taken twice', async () => {
    const s = await setup();
    const key = freshKey();
    const a = (await s.create('expense', 'Mascotas', key)).json().account;
    expect((await s.create('expense', 'Mascotas', key)).json().account.id).toBe(a.id);
    expect((await s.create('expense', ' mascotas ')).json().error.code).toBe('category_name_taken');
    expect((await s.create('income', 'Mascotas')).statusCode).toBe(201);
    expect((await s.create('asset', 'Caja fuerte')).statusCode).toBe(400);
  });

  it('renames a template category, and can give it back its translated name', async () => {
    const s = await setup();
    const renamed = await request('PATCH', `/v1/spaces/${s.space}/categories/${s.ids.food}`, { name: 'Supermercado' }, s.cookie);
    expect(renamed.json().account).toMatchObject({ name: 'Supermercado', templateKey: 'food' });
    const back = await request('PATCH', `/v1/spaces/${s.space}/categories/${s.ids.food}`, { name: null }, s.cookie);
    expect(back.json().account.name).toBeNull();
    const own = (await s.create('expense', 'Mascotas')).json().account;
    expect((await request('PATCH', `/v1/spaces/${s.space}/categories/${own.id}`, { name: null }, s.cookie)).json().error.code).toBe('name_required');
    expect((await request('PATCH', `/v1/spaces/${s.space}/categories/${s.ids.bank}`, { name: 'x' }, s.cookie)).json().error.code).toBe('not_a_category');
    expect((await request('PATCH', `/v1/spaces/${s.space}/categories/${s.ids.group_expense}`, { name: 'x' }, s.cookie)).json().error.code).toBe(
      'not_a_category',
    );
  });
});

describe('AC-04.5 a category holding entries is never deleted', () => {
  it('refuses, offering archival instead; the history stays', async () => {
    const s = await setup();
    await s.spend(s.ids.food!, '100000');
    const res = await s.remove(s.ids.food!);
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatchObject({ code: 'category_has_entries', details: { entryLines: 1, offer: 'archive' } });
    const archived = await request('POST', `/v1/spaces/${s.space}/accounts/${s.ids.food}/archive`, undefined, s.cookie);
    expect(archived.json().account).toMatchObject({ archived: true, balanceMinor: '100000' });
    expect((await s.remove(s.ids.food!)).json().error.code).toBe('category_has_entries');
  });

  it('a template category is archived, not deleted, even when empty', async () => {
    const s = await setup();
    expect((await s.remove(s.ids.education!)).json().error).toMatchObject({ code: 'category_from_template', details: { offer: 'archive' } });
  });

  it('an unused category of your own can go; one a budget refers to cannot', async () => {
    const s = await setup();
    const pets = (await s.create('expense', 'Mascotas')).json().account;
    expect((await s.remove(pets.id)).statusCode).toBe(204);
    expect((await s.list()).find((a) => a.id === pets.id)).toBeUndefined();
    const gym = (await s.create('expense', 'Gimnasio')).json().account;
    await request('PUT', `/v1/spaces/${s.space}/budgets/2026-11/${gym.id}`, { amountMinor: '100000' }, s.cookie);
    expect((await s.remove(gym.id)).json().error.code).toBe('category_in_use');
  });

  it('the database itself refuses to delete an account that holds entries', async () => {
    const s = await setup();
    const pets = (await s.create('expense', 'Mascotas')).json().account;
    await s.spend(pets.id, '1000');
    const code = await t.db
      .delete(accounts)
      .where(eq(accounts.id, pets.id))
      .then(
        () => null,
        (e: { code?: string; cause?: { code?: string } }) => e.cause?.code ?? e.code,
      );
    expect(code).toBe('UF011');
  });
});

describe('merging one category into another (FR-045)', () => {
  it('its lines stay as posted, and totals count them as the category it joined', async () => {
    const s = await setup();
    const restaurants = (await s.create('expense', 'Restaurantes')).json().account;
    await s.spend(restaurants.id, '100000');
    await s.spend(s.ids.food!, '300000');
    const res = await s.merge(restaurants.id, s.ids.food!);
    expect(res.statusCode).toBe(200);
    expect(res.json().account).toMatchObject({ archived: true, mergedIntoId: s.ids.food, balanceMinor: '100000' });
    expect(await s.month()).toEqual({
      month: '2026-11',
      totalMinor: '400000',
      categories: [{ categoryAccountId: s.ids.food, amountMinor: '400000', spentMinor: '400000', refundedMinor: '0', count: 2 }],
    });
  });

  it('budgets join the target’s, and the budget counts the merged spending', async () => {
    const s = await setup();
    const restaurants = (await s.create('expense', 'Restaurantes')).json().account;
    await request('PUT', `/v1/spaces/${s.space}/budgets/2026-11/${restaurants.id}`, { amountMinor: '50000' }, s.cookie);
    await request('PUT', `/v1/spaces/${s.space}/budgets/2026-11/${s.ids.food}`, { amountMinor: '100000' }, s.cookie);
    await request('PUT', `/v1/spaces/${s.space}/budgets/2026-12/${restaurants.id}`, { amountMinor: '70000' }, s.cookie);
    await s.spend(restaurants.id, '30000');
    await s.merge(restaurants.id, s.ids.food!);
    const nov = (await request('GET', `/v1/spaces/${s.space}/budgets?month=2026-11`, undefined, s.cookie)).json();
    expect(nov.lines).toEqual([expect.objectContaining({ categoryAccountId: s.ids.food, budgetMinor: '150000', actualMinor: '30000' })]);
    expect(nov.unbudgeted).toEqual([]);
    const dec = (await request('GET', `/v1/spaces/${s.space}/budgets?month=2026-12`, undefined, s.cookie)).json();
    expect(dec.lines).toEqual([expect.objectContaining({ categoryAccountId: s.ids.food, budgetMinor: '70000' })]);
  });

  it('a merged category takes nothing new, stays archived, and cannot merge again', async () => {
    const s = await setup();
    const restaurants = (await s.create('expense', 'Restaurantes')).json().account;
    await s.merge(restaurants.id, s.ids.food!);
    expect((await s.spend(restaurants.id, '100')).json().error.code).toBe('account_not_postable');
    const unarchive = await request('POST', `/v1/spaces/${s.space}/accounts/${restaurants.id}/unarchive`, undefined, s.cookie);
    expect(unarchive.json().error.code).toBe('account_merged');
    expect((await s.merge(restaurants.id, s.ids.housing!)).json().error.code).toBe('account_merged');
  });

  it('follows a chain: A into B, then B into C, counts A as C', async () => {
    const s = await setup();
    const a = (await s.create('expense', 'Cafés')).json().account;
    const b = (await s.create('expense', 'Restaurantes')).json().account;
    await s.spend(a.id, '10000');
    await s.spend(b.id, '20000');
    await s.merge(a.id, b.id);
    await s.merge(b.id, s.ids.food!);
    expect((await s.month()).categories).toEqual([expect.objectContaining({ categoryAccountId: s.ids.food, amountMinor: '30000', count: 2 })]);
  });

  it('recurring income that named it now names the target', async () => {
    const s = await setup();
    const tutoring = (await s.create('income', 'Tutorías')).json().account;
    const rule = (
      await request(
        'POST',
        `/v1/spaces/${s.space}/income-rules`,
        { source: 'Familia Pérez', amountMinor: '800000', cadence: 'monthly', dayOfMonth: 20, startsOn: '2026-11-01', categoryAccountId: tutoring.id },
        s.cookie,
        freshKey(),
      )
    ).json().rule;
    await s.merge(tutoring.id, s.ids.freelance_income!);
    const [row] = await t.db.select().from(incomeRules).where(eq(incomeRules.id, rule.id));
    expect(row!.categoryAccountId).toBe(s.ids.freelance_income);
    const got = await request('POST', `/v1/spaces/${s.space}/income-rules/${rule.id}/instances/2026-11-20/receive`, { depositAccountId: s.ids.bank }, s.cookie, freshKey());
    expect(got.statusCode).toBe(200);
  });

  it('refuses itself, another kind, an archived target, and a money account', async () => {
    const s = await setup();
    const own = (await s.create('expense', 'Restaurantes')).json().account;
    expect((await s.merge(own.id, own.id)).json().error.code).toBe('merge_into_itself');
    expect((await s.merge(own.id, s.ids.salary!)).json().error.code).toBe('merge_type_mismatch');
    await request('POST', `/v1/spaces/${s.space}/accounts/${s.ids.housing}/archive`, undefined, s.cookie);
    expect((await s.merge(own.id, s.ids.housing!)).json().error.code).toBe('account_not_postable');
    expect((await s.merge(own.id, s.ids.bank!)).json().error.code).toBe('not_a_category');
  });

  it('categories UFE posts to on its own can be renamed, but not archived or merged away', async () => {
    const s = await setup();
    for (const key of ['income_tax', 'cash_over_short', 'salary', 'freelance_income']) {
      expect((await s.merge(s.ids[key]!, s.ids.other_expense!)).json().error.code, key).toBe('category_required');
      const archived = await request('POST', `/v1/spaces/${s.space}/accounts/${s.ids[key]}/archive`, undefined, s.cookie);
      expect(archived.json().error.code, key).toBe('category_required');
    }
    const accountsNow = await s.list();
    expect(accountsNow.find((a) => a.templateKey === 'income_tax')).toMatchObject({ required: true });
    expect(accountsNow.find((a) => a.templateKey === 'food')).toMatchObject({ required: false });
    const renamed = await request('PATCH', `/v1/spaces/${s.space}/categories/${s.ids.income_tax}`, { name: 'ISR retenido' }, s.cookie);
    expect(renamed.statusCode).toBe(200);
  });

  it('only people who manage accounts can change categories', async () => {
    const s = await setup();
    const outsider = await signedIn('pedro@example.com');
    expect((await request('POST', `/v1/spaces/${s.space}/categories`, { type: 'expense', name: 'X' }, outsider, freshKey())).statusCode).toBe(403);
    expect((await request('DELETE', `/v1/spaces/${s.space}/categories/${s.ids.food}`, undefined, outsider)).statusCode).toBe(403);
  });
});
