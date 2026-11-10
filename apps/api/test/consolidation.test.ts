import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { accounts, journalEntries, journalLines } from '../src/db/schema';
import { createHash } from 'node:crypto';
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
const freshKey = () => `cons-test-${++keys}-0000`;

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



type Acc = { id: string; templateKey: string | null };
type Total = { byEntity: { entityId: string; amountMinor: string }[]; eliminationsMinor: string; consolidatedMinor: string };
type Report = {
  group: { members: { spaceId: string; rate: string; rateSource: string }[] };
  rows: { key: string; type: string; byEntity: { entityId: string; localMinor: string; amountMinor: string }[]; eliminationsMinor: string; consolidatedMinor: string }[];
  totals: Record<string, Total>;
};

async function owner(email = 'duena@example.com') {
  const cookie = await signedIn(email);
  const business = async (name: string) => {
    const id: string = (await request('POST', '/v1/spaces', { kind: 'business', name }, cookie)).json().space.id;
    const list: Acc[] = (await request('GET', `/v1/spaces/${id}/accounts`, undefined, cookie)).json().accounts;
    const ids = Object.fromEntries(list.filter((a) => a.templateKey).map((a) => [a.templateKey, a.id])) as Record<string, string>;
    const post = async (description: string, debit: string, credit: string, amountMinor: string) => {
      const res = await request('POST', `/v1/spaces/${id}/entries`, { date: '2026-11-05', description, lines: [{ accountId: ids[debit], direction: 'debit', amountMinor }, { accountId: ids[credit], direction: 'credit', amountMinor }] }, cookie, freshKey());
      if (res.statusCode !== 201) throw new Error(res.body);
    };
    return { id, ids, post };
  };
  const call = (method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) => request(method, `/v1/me/consolidations${path}`, body, cookie);
  const ok = async (method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) => {
    const res = await call(method, path, body);
    if (res.statusCode >= 300) throw new Error(`${path}: ${res.body}`);
    return res.json();
  };
  return { cookie, business, call, ok };
}

/** A shop that sells RD$10,000 to its owner's own workshop, besides its other trade. */
async function twoBusinesses() {
  const o = await owner();
  const shop = await o.business('Colmado Doña Rosa');
  const workshop = await o.business('Taller Rosa');
  await shop.post('Ventas del mes', 'cash_register', 'sales', '5000000');
  await shop.post('Venta al taller', 'bank', 'sales', '1000000');
  await workshop.post('Compra al colmado', 'other_expense', 'bank', '1000000');
  await workshop.post('Alquiler', 'rent', 'bank', '500000');
  const { consolidation } = await o.ok('POST', '', {
    name: 'Negocios de Rosa',
    presentationCurrency: 'DOP',
    members: [
      { spaceId: shop.id, rate: '1', rateSource: 'Misma moneda' },
      { spaceId: workshop.id, rate: '1', rateSource: 'Misma moneda' },
    ],
  });
  const report = async (): Promise<Report> => o.ok('GET', `/${consolidation.id}/report?from=2026-11-01&to=2026-11-30`);
  return { ...o, shop, workshop, group: consolidation.id as string, report };
}

const decomposes = (r: Report) => {
  for (const row of r.rows) expect(BigInt(row.consolidatedMinor), row.key).toBe(row.byEntity.reduce((s, x) => s + BigInt(x.amountMinor), 0n) + BigInt(row.eliminationsMinor));
  for (const [k, t] of Object.entries(r.totals)) expect(BigInt(t.consolidatedMinor), k).toBe(t.byEntity.reduce((s, x) => s + BigInt(x.amountMinor), 0n) + BigInt(t.eliminationsMinor));
};

const entryCount = async (spaceId: string) => ((await t.db.execute(sql`select count(*)::int as n from journal_entries where space_id = ${spaceId}`)).rows[0] as { n: number }).n;

// The test clock reads 2026-11-14.
describe('US-124 businesses seen together, books never merged', () => {
  it('FR-288, AC-28.4: every consolidated figure opens into each business and the eliminations', async () => {
    const x = await twoBusinesses();
    const r = await x.report();
    decomposes(r);
    expect(r.totals.income).toMatchObject({ eliminationsMinor: '0', consolidatedMinor: '6000000' });
    expect(r.totals.result!.consolidatedMinor).toBe('4500000');
    const sales = r.rows.find((row) => row.key === 't:sales')!;
    expect(sales.byEntity).toEqual([{ entityId: x.shop.id, localMinor: '6000000', amountMinor: '6000000' }]);
  });

  it('FR-289, AC-28.5: an elimination is a report adjustment — neither business’s ledger gets an entry', async () => {
    const x = await twoBusinesses();
    const before = [await entryCount(x.shop.id), await entryCount(x.workshop.id)];
    await x.ok('POST', `/${x.group}/eliminations`, {
      description: 'Venta del colmado al taller',
      effectiveOn: '2026-11-05',
      lines: [
        { entityId: x.shop.id, accountId: x.shop.ids.sales, direction: 'debit', amountMinor: '1000000' },
        { entityId: x.workshop.id, accountId: x.workshop.ids.other_expense, direction: 'credit', amountMinor: '1000000' },
      ],
    });
    expect([await entryCount(x.shop.id), await entryCount(x.workshop.id)]).toEqual(before);
    const r = await x.report();
    decomposes(r);
    // The group sold RD$50,000 outside itself and spent RD$5,000 outside itself.
    expect(r.totals.income).toMatchObject({ eliminationsMinor: '-1000000', consolidatedMinor: '5000000' });
    expect(r.totals.expense).toMatchObject({ eliminationsMinor: '-1000000', consolidatedMinor: '500000' });
    expect(r.totals.result!.consolidatedMinor).toBe('4500000');
    // Outside its period, it adjusts nothing.
    const later: Report = await x.ok('GET', `/${x.group}/report?from=2026-12-01&to=2026-12-31`);
    expect(later.totals.income!.eliminationsMinor).toBe('0');

    expect((await x.call('POST', `/${x.group}/eliminations`, { description: 'Mal', effectiveOn: '2026-11-05', lines: [
      { entityId: x.shop.id, accountId: x.shop.ids.sales, direction: 'debit', amountMinor: '100' },
      { entityId: x.workshop.id, accountId: x.workshop.ids.other_expense, direction: 'credit', amountMinor: '99' },
    ] })).json().error.code).toBe('elimination_unbalanced');
    expect((await x.call('POST', `/${x.group}/eliminations`, { description: 'Mal', effectiveOn: '2026-11-05', lines: [
      { entityId: x.shop.id, accountId: x.shop.ids.sales, direction: 'debit', amountMinor: '100' },
      { entityId: x.shop.id, accountId: x.shop.ids.bank, direction: 'credit', amountMinor: '100' },
    ] })).json().error.code).toBe('elimination_not_intercompany');
    expect((await x.call('POST', `/${x.group}/eliminations`, { description: 'Mal', effectiveOn: '2026-11-05', lines: [
      { entityId: x.shop.id, accountId: x.workshop.ids.sales, direction: 'debit', amountMinor: '100' },
      { entityId: x.workshop.id, accountId: x.workshop.ids.other_expense, direction: 'credit', amountMinor: '100' },
    ] })).json().error.code).toBe('account_not_found');
  });

  it('INV-37: no consolidated ledger exists — nothing of a consolidation is an entry, or travels with a business', async () => {
    const rows = (await t.db.execute(sql`
      select c.table_name, c.column_name from information_schema.columns c
       where c.table_schema = 'public' and c.table_name like 'consolidation%'
    `)).rows as { table_name: string; column_name: string }[];
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      expect(r.column_name, r.table_name).not.toBe('space_id');
      expect(r.column_name, r.table_name).not.toBe('entry_id');
    }
    const refs = (await t.db.execute(sql`
      select tc.table_name from information_schema.table_constraints tc
        join information_schema.constraint_column_usage u on u.constraint_name = tc.constraint_name
       where tc.constraint_type = 'FOREIGN KEY' and tc.table_name like 'consolidation%' and u.table_name in ('journal_entries', 'journal_lines')
    `)).rows;
    expect(refs).toEqual([]);
  });

  it('FR-290: each business converts at its stated rate, from its stated source', async () => {
    const x = await twoBusinesses();
    const { consolidation } = await x.ok('PUT', `/${x.group}/members/${x.workshop.id}`, { rate: '2', rateSource: 'Prueba de conversión' });
    expect(consolidation.members.find((m: { spaceId: string }) => m.spaceId === x.workshop.id)).toMatchObject({ rate: '2', rateSource: 'Prueba de conversión' });
    const r = await x.report();
    decomposes(r);
    const rent = r.rows.find((row) => row.key === 't:rent')!;
    expect(rent.byEntity).toEqual([{ entityId: x.workshop.id, localMinor: '500000', amountMinor: '1000000' }]);
  });

  it('FR-288: only businesses the person may read, and only their own consolidations', async () => {
    const x = await twoBusinesses();
    const other = await owner('otra@example.com');
    const theirs = await other.business('Ferretería Ajena');
    const res = await x.call('POST', '', { name: 'X', presentationCurrency: 'DOP', members: [{ spaceId: x.shop.id, rate: '1', rateSource: 'm' }, { spaceId: theirs.id, rate: '1', rateSource: 'm' }] });
    expect(res.json().error).toMatchObject({ code: 'entity_not_permitted', details: { spaceId: theirs.id } });
    const personal = (await request('GET', '/v1/spaces', undefined, x.cookie)).json().spaces.find((s: { kind: string }) => s.kind === 'personal').id;
    expect((await x.call('POST', '', { name: 'X', presentationCurrency: 'DOP', members: [{ spaceId: x.shop.id, rate: '1', rateSource: 'm' }, { spaceId: personal, rate: '1', rateSource: 'm' }] })).json().error.code).toBe('business_only');
    expect((await other.call('GET', `/${x.group}/report?from=2026-11-01&to=2026-11-30`)).json().error.code).toBe('consolidation_not_found');
    expect((await other.ok('GET', '')).consolidations).toEqual([]);
    expect((await x.call('GET', `/${x.group}/report?from=2026-11-30&to=2026-11-01`)).json().error.code).toBe('period_invalid');
  });
});
