import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { Role } from '../src/db/schema';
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
const freshKey = () => `dependents-test-${++keys}-0000`;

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

async function personal(email = 'rosa@example.com') {
  const cookie = await signedIn(email);
  const space: string = (await request('GET', '/v1/auth/session', undefined, cookie)).json().activeSpaceId;
  const accounts = (await request('GET', `/v1/spaces/${space}/accounts`, undefined, cookie)).json().accounts as { id: string; templateKey: string | null }[];
  const ids = Object.fromEntries(accounts.filter((a) => a.templateKey).map((a) => [a.templateKey, a.id])) as Record<string, string>;
  const category = async (name: string) => (await request('POST', `/v1/spaces/${space}/categories`, { type: 'expense', name }, cookie, freshKey())).json().account.id as string;
  const spend = (categoryId: string, amountMinor: string, date: string, refund = false) =>
    request(
      'POST',
      `/v1/spaces/${space}/entries`,
      {
        date,
        description: 'Gasto',
        lines: refund
          ? [{ accountId: ids.bank, direction: 'debit', amountMinor }, { accountId: categoryId, direction: 'credit', amountMinor }]
          : [{ accountId: categoryId, direction: 'debit', amountMinor }, { accountId: ids.bank, direction: 'credit', amountMinor }],
      },
      cookie,
      freshKey(),
    );
  const base = `/v1/spaces/${space}/dependents`;
  const add = (body: Record<string, unknown>, key = freshKey()) => request('POST', base, { name: 'Sofía', relationship: 'child', ...body }, cookie, key);
  const list = async (month?: string) => (await request('GET', `${base}${month ? `?month=${month}` : ''}`, undefined, cookie)).json();
  return { cookie, space, ids, category, spend, add, list, base };
}

// The test clock reads 2026-11-14.
describe('US-037 the true cost of a dependent', () => {
  it('FR-078: a name, a relationship and her categories — and what she cost, this month and over a year', async () => {
    const p = await personal();
    const school = await p.category('Colegio de Sofía');
    await p.spend(school, '200000', '2026-10-05');
    await p.spend(school, '300000', '2026-11-05');
    await p.spend(school, '50000', '2026-11-08', true); // a refund
    await p.spend(school, '999900', '2025-10-31'); // more than a year back
    await p.spend(p.ids.health!, '80000', '2026-11-06');
    const res = await p.add({ categoryAccountIds: [school, p.ids.health], note: 'Cuarto grado' });
    expect(res.statusCode).toBe(201);
    expect(res.json().dependent).toMatchObject({
      name: 'Sofía',
      relationship: 'child',
      note: 'Cuarto grado',
      archived: false,
      monthMinor: '330000',
      last12Minor: '530000',
      averageMinor: '44167',
    });
    const view = await p.list();
    expect(view.month).toBe('2026-11');
    expect(view.dependents[0].categories).toEqual(
      expect.arrayContaining([
        { id: school, monthMinor: '250000', last12Minor: '450000' },
        { id: p.ids.health, monthMinor: '80000', last12Minor: '80000' },
      ]),
    );
    // October, seen from October.
    expect((await p.list('2026-10')).dependents[0]).toMatchObject({ monthMinor: '200000' });
  });

  it('no identity document is asked for, or kept', async () => {
    const p = await personal();
    const res = await p.add({ relationship: 'parent', name: 'Don Ramón', cedula: '001-1234567-8' });
    expect(res.statusCode).toBe(201);
    expect(JSON.stringify(res.json())).not.toContain('001-1234567-8');
  });

  it('a category is one dependent\u2019s at most; an edit replaces the list; archiving frees it', async () => {
    const p = await personal();
    const school = await p.category('Colegio');
    const sofia = (await p.add({ categoryAccountIds: [school] })).json().dependent;
    const clash = await p.add({ name: 'Mateo', categoryAccountIds: [school] });
    expect(clash.statusCode).toBe(409);
    expect(clash.json().error).toMatchObject({ code: 'category_attributed', details: { dependentName: 'Sofía' } });
    const edited = (await request('PATCH', `${p.base}/${sofia.id}`, { categoryAccountIds: [p.ids.education], name: 'Sofía María' }, p.cookie)).json().dependent;
    expect(edited).toMatchObject({ name: 'Sofía María', categories: [expect.objectContaining({ id: p.ids.education })] });
    expect((await p.add({ name: 'Mateo', categoryAccountIds: [school] })).statusCode).toBe(201);
    const archived = (await request('POST', `${p.base}/${sofia.id}/archive`, {}, p.cookie)).json().dependent;
    expect(archived).toMatchObject({ archived: true, categories: [] });
    const list = await p.list();
    expect(list.dependents.map((d: { name: string }) => d.name)).toEqual(['Mateo', 'Sofía María']);
  });

  it('only spending categories, only in a person\u2019s or a household\u2019s space', async () => {
    const p = await personal();
    expect((await p.add({ categoryAccountIds: [p.ids.bank] })).json().error.code).toBe('not_expense_category');
    expect((await p.add({ relationship: 'cousin' })).statusCode).toBe(400);
    const colmado: string = (await request('POST', '/v1/spaces', { kind: 'business', name: 'Colmado' }, p.cookie)).json().space.id;
    expect((await request('GET', `/v1/spaces/${colmado}/dependents`, undefined, p.cookie)).json().error.code).toBe('not_for_business');
    const outsider = await signedIn('pedro@example.com');
    expect((await request('GET', p.base, undefined, outsider)).statusCode).toBe(403);
  });

  it('in a household, the cost is the household\u2019s: a member\u2019s private purchase does not move it', async () => {
    const ana = await signedIn('ana@example.com');
    const luis = await signedIn('luis@example.com');
    const casa: string = (await request('POST', '/v1/spaces', { kind: 'household', name: 'Casa' }, ana)).json().space.id;
    await join(ana, casa, 'luis@example.com', 'contributor' as Role, luis);
    const ids = Object.fromEntries(
      ((await request('GET', `/v1/spaces/${casa}/accounts`, undefined, ana)).json().accounts as { id: string; templateKey: string | null }[])
        .filter((a) => a.templateKey)
        .map((a) => [a.templateKey, a.id]),
    ) as Record<string, string>;
    await request('PUT', `/v1/spaces/${casa}/accounts/${ids.household_bank}/sharing`, { visibility: 'space' }, ana);
    const abuela = (await request('POST', `/v1/spaces/${casa}/dependents`, { name: 'Abuela', relationship: 'grandparent', categoryAccountIds: [ids.health] }, ana, freshKey())).json().dependent;
    const post = (who: string, from: string, amountMinor: string) =>
      request(
        'POST',
        `/v1/spaces/${casa}/entries`,
        { date: '2026-11-10', description: 'Medicinas', lines: [{ accountId: ids.health, direction: 'debit', amountMinor }, { accountId: from, direction: 'credit', amountMinor }] },
        who,
        freshKey(),
      );
    await post(ana, ids.household_bank!, '150000');
    const wallet = (await request('POST', `/v1/spaces/${casa}/accounts`, { kind: 'cash', name: 'Cartera de Luis', openingBalanceMinor: '500000' }, luis, freshKey())).json().account;
    await post(luis, wallet.id, '40000');
    for (const who of [ana, luis]) {
      const d = (await request('GET', `/v1/spaces/${casa}/dependents`, undefined, who)).json().dependents[0];
      expect(d).toMatchObject({ id: abuela.id, monthMinor: '150000' });
    }
  });
});
