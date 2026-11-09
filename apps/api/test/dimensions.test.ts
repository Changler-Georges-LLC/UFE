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
const freshKey = () => `dim-test-${++keys}-0000`;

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

async function business(email = 'rosa@example.com') {
  const cookie = await signedIn(email);
  const id: string = (await request('POST', '/v1/spaces', { kind: 'business', name: 'Taller Rosa' }, cookie)).json().space.id;
  const list = async (): Promise<Acc[]> => (await request('GET', `/v1/spaces/${id}/accounts`, undefined, cookie)).json().accounts;
  const ids = Object.fromEntries((await list()).filter((a) => a.templateKey).map((a) => [a.templateKey, a.id])) as Record<string, string>;
  const call = (method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown, key?: string) => request(method, `/v1/spaces/${id}/${path}`, body, cookie, key);
  const ok = async (method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown, key?: string) => {
    const res = await call(method, path, body, key);
    if (res.statusCode >= 300) throw new Error(`${path}: ${res.body}`);
    return res.json();
  };
  /** Debit less credit on an account, from the journal itself. */
  const net = async (key: string) => {
    const rows = await t.db.select().from(journalLines).where(eq(journalLines.accountId, ids[key]!));
    return rows.reduce((s, l) => s + (l.direction === 'debit' ? l.amountMinor : -l.amountMinor), 0n);
  };
  /** Every entry and line of the space, byte for byte, hashed — AC-27.2 / AC-27.4. */
  const ledgerHash = async (exclude: string[] = []) => {
    const entries = await t.db
      .select()
      .from(journalEntries)
      .where(and(eq(journalEntries.spaceId, id), ...(exclude.length ? [sql`${journalEntries.id} not in (${sql.join(exclude.map((x) => sql`${x}`), sql`, `)})`] : [])))
      .orderBy(asc(journalEntries.createdAt), asc(journalEntries.id));
    const lines = entries.length
      ? await t.db
          .select()
          .from(journalLines)
          .where(inArray(journalLines.entryId, entries.map((e) => e.id)))
          .orderBy(asc(journalLines.entryId), asc(journalLines.lineNo))
      : [];
    const text = JSON.stringify([entries, lines], (_, v) => (typeof v === 'bigint' ? v.toString() : v));
    return createHash('sha256').update(text).digest('hex');
  };
  return { cookie, id, ids, call, ok, net, ledgerHash };
}


type Row = { valueId: string | null; incomeMinor: string; expenseMinor: string; resultMinor: string; budget: { incomeMinor: string; expenseMinor: string } | null; committedMinor: string; remainingMinor: string | null };
type View = { report: Record<'cost_centre' | 'project', { rows: Row[]; totals: { incomeMinor: string; expenseMinor: string; resultMinor: string } }>; commitments: { id: string; state: string; billId: string | null }[] };

/** A business with two cost centres, a project, and a November of sales and costs. */
async function shop(email = 'taller@example.com') {
  const b = await business(email);
  const value = async (kind: string, name: string): Promise<string> => (await b.ok('POST', 'dimensions', { kind, name })).value.id;
  const tienda = await value('cost_centre', 'Tienda');
  const taller = await value('cost_centre', 'Taller');
  const obra = await value('project', 'Remodelación Pérez');
  const entry = async (description: string, account: string, amountMinor: string, income: boolean, dimensions?: Record<string, string>) =>
    (
      await b.ok(
        'POST',
        'entries',
        {
          date: '2026-11-05',
          description,
          ...(dimensions ? { dimensions } : {}),
          lines: income
            ? [
                { accountId: b.ids.bank, direction: 'debit', amountMinor },
                { accountId: b.ids[account], direction: 'credit', amountMinor },
              ]
            : [
                { accountId: b.ids[account], direction: 'debit', amountMinor },
                { accountId: b.ids.bank, direction: 'credit', amountMinor },
              ],
        },
        freshKey(),
      )
    ).entry;
  await entry('Ventas mostrador', 'sales', '5000000', true, { costCentreId: tienda });
  await entry('Reparación Pérez', 'sales', '3000000', true, { costCentreId: taller, projectId: obra });
  await entry('Alquiler tienda', 'rent', '1500000', false, { costCentreId: tienda });
  const untagged = await entry('Luz', 'utilities', '400000', false);
  const view = async (month = '2026-11'): Promise<View> => b.ok('GET', `dimensions?month=${month}`);
  return { ...b, tienda, taller, obra, entry, untagged, view };
}

const row = (v: View, kind: 'cost_centre' | 'project', id: string | null) => v.report[kind].rows.find((r) => r.valueId === id)!;

// The test clock reads 2026-11-14.
describe('US-121 budgets by cost centre and project', () => {
  it('FR-279: each cost centre shows what it earned and spent; the rows, untagged included, add up to the month', async () => {
    const s = await shop();
    const v = await s.view();
    expect(row(v, 'cost_centre', s.tienda)).toMatchObject({ incomeMinor: '5000000', expenseMinor: '1500000', resultMinor: '3500000' });
    expect(row(v, 'cost_centre', s.taller)).toMatchObject({ incomeMinor: '3000000', expenseMinor: '0', resultMinor: '3000000' });
    expect(row(v, 'cost_centre', null)).toMatchObject({ incomeMinor: '0', expenseMinor: '400000' });
    expect(row(v, 'project', s.obra)).toMatchObject({ incomeMinor: '3000000' });
    for (const kind of ['cost_centre', 'project'] as const) {
      const sum = v.report[kind].rows.reduce((t, r) => t + BigInt(r.resultMinor), 0n);
      expect(sum.toString()).toBe(v.report[kind].totals.resultMinor);
      expect(v.report[kind].totals).toEqual({ incomeMinor: '8000000', expenseMinor: '1900000', resultMinor: '6100000' });
    }
  });

  it('FR-279: any entry can be tagged afterwards — the ledger untouched — and a reversal sits where its entry sat', async () => {
    const s = await shop();
    const before = await s.ledgerHash();
    expect(await s.ok('PUT', `entries/${s.untagged.id}/dimensions`, { costCentreId: s.tienda })).toEqual({ lines: 1 });
    expect(await s.ledgerHash()).toBe(before);
    let v = await s.view();
    expect(row(v, 'cost_centre', s.tienda).expenseMinor).toBe('1900000');
    expect(v.report.cost_centre.rows.find((r) => r.valueId === null)).toBeUndefined();

    const { entry: reversal } = await s.ok('POST', `entries/${s.untagged.id}/reversal`, { reason: 'wrong_amount' }, freshKey());
    v = await s.view();
    expect(row(v, 'cost_centre', s.tienda).expenseMinor).toBe('1500000');
    // Moving the reversal moves its entry with it, and the other way round.
    await s.ok('PUT', `entries/${reversal.id}/dimensions`, { costCentreId: s.taller });
    v = await s.view();
    expect(row(v, 'cost_centre', s.taller).expenseMinor).toBe('0');
    expect(row(v, 'cost_centre', s.tienda).expenseMinor).toBe('1500000');
    // null takes it out.
    await s.ok('PUT', `entries/${s.untagged.id}/dimensions`, { costCentreId: null });
    expect((await s.view()).report.cost_centre.rows.find((r) => r.valueId === null)).toBeUndefined();
  });

  it('FR-279: each value has its own budget; spent and committed come off it', async () => {
    const s = await shop();
    const res = await s.call('PUT', `dimensions/${s.tienda}/budget`, { month: '2026-11', expenseMinor: '2000000', incomeMinor: '6000000' });
    expect(res.statusCode).toBe(204);
    await s.ok('POST', 'commitments', { description: 'Estantes nuevos', amountMinor: '300000', expectedOn: '2026-11-25', costCentreId: s.tienda }, freshKey());
    const r = row(await s.view(), 'cost_centre', s.tienda);
    expect(r).toMatchObject({ budget: { expenseMinor: '2000000', incomeMinor: '6000000' }, committedMinor: '300000', remainingMinor: '200000' });
    // Changed: a budget is a plan.
    await s.call('PUT', `dimensions/${s.tienda}/budget`, { month: '2026-11', expenseMinor: '1000000', incomeMinor: '6000000' });
    expect(row(await s.view(), 'cost_centre', s.tienda).remainingMinor).toBe('-800000');
  });

  it('FR-280: a commitment is tracked before any bill, and is never a payable — no entry, no balance', async () => {
    const s = await shop();
    const supplier = (await s.ok('POST', 'suppliers', { name: 'Maderas del Cibao' }, freshKey())).supplier;
    const entries = async () => (await t.db.select({ id: journalEntries.id }).from(journalEntries).where(eq(journalEntries.spaceId, s.id))).length;
    const before = { entries: await entries(), payables: await s.net('payables'), hash: await s.ledgerHash() };
    const { commitment } = await s.ok('POST', 'commitments', { description: 'Madera para la obra', supplierId: supplier.id, amountMinor: '900000', expectedOn: '2026-11-20', projectId: s.obra }, freshKey());
    expect(commitment).toMatchObject({ state: 'open', supplierName: 'Maderas del Cibao', amountMinor: '900000' });
    expect(await entries()).toBe(before.entries);
    expect(await s.net('payables')).toBe(before.payables);
    expect(await s.ledgerHash()).toBe(before.hash);
    expect(row(await s.view(), 'project', s.obra).committedMinor).toBe('900000');
    expect((await s.call('POST', 'commitments', { description: 'Sin destino', amountMinor: '100', expectedOn: '2026-11-20' }, freshKey())).json().error.code).toBe('dimension_required');

    // The bill comes: now it is a payable — through the bill, not the commitment.
    const bill = (await s.ok('POST', 'bills', { supplierId: supplier.id, billedOn: '2026-11-12', lines: [{ description: 'Madera', amountMinor: '950000', expenseAccountId: s.ids.other_expense }] }, freshKey())).bill;
    const closed = (await s.ok('POST', `commitments/${commitment.id}/close`, { outcome: 'billed', billId: bill.id })).commitment;
    expect(closed).toMatchObject({ state: 'billed', billId: bill.id });
    expect(row(await s.view(), 'project', s.obra).committedMinor).toBe('0');
    expect((await s.call('POST', `commitments/${commitment.id}/close`, { outcome: 'cancelled' })).json().error.code).toBe('commitment_closed');
  });

  it('refuses a value of the wrong kind, a tag on a balance-sheet line, and another business’s values — in the database too', async () => {
    const s = await shop();
    expect((await s.call('PUT', `entries/${s.untagged.id}/dimensions`, { costCentreId: s.obra })).json().error.code).toBe('dimension_kind_mismatch');
    const transfer = (await s.ok('POST', 'transfers', { fromAccountId: s.ids.bank, toAccountId: s.ids.cash_register, amountMinor: '100', date: '2026-11-05' }, freshKey())).entry;
    expect((await s.call('PUT', `entries/${transfer.id}/dimensions`, { costCentreId: s.tienda })).json().error.code).toBe('nothing_to_tag');
    expect((await s.call('POST', 'dimensions', { kind: 'cost_centre', name: 'tienda' })).json().error.code).toBe('name_taken');
    const other = await shop('otro@example.com');
    const res = await s.call('POST', 'entries', { date: '2026-11-05', description: 'X', dimensions: { costCentreId: other.tienda }, lines: [{ accountId: s.ids.rent, direction: 'debit', amountMinor: '100' }, { accountId: s.ids.bank, direction: 'credit', amountMinor: '100' }] }, freshKey());
    expect(res.json().error.code).toBe('dimension_invalid');
    const [line] = await t.db.select().from(journalLines).where(and(eq(journalLines.entryId, transfer.id)));
    const err = await t.db.execute(sql`insert into line_dimensions (space_id, line_id, kind, value_id, actor_user_id) values (${s.id}, ${line!.id}, 'cost_centre', ${s.tienda}, ${transfer.actorUserId})`).catch((e: { cause?: { code?: string } }) => e);
    expect((err as { cause?: { code?: string } }).cause?.code).toBe('UF021');
  });

  it('a restored copy reports the same: values, tags, budgets and commitments come back', async () => {
    const s = await shop();
    await s.call('PUT', `dimensions/${s.tienda}/budget`, { month: '2026-11', expenseMinor: '2000000', incomeMinor: '6000000' });
    await s.ok('POST', 'commitments', { description: 'Estantes', amountMinor: '300000', expectedOn: '2026-11-25', costCentreId: s.tienda }, freshKey());
    const original = await s.view();
    const archive = (await request('POST', `/v1/spaces/${s.id}/export`, {}, s.cookie)).rawPayload;
    const res = await t.app.inject({ method: 'POST', url: '/v1/restore', payload: archive, headers: { cookie: `${SESSION_COOKIE}=${s.cookie}`, 'content-type': 'application/zip' } });
    expect(res.statusCode).toBe(201);
    const copy: View = (await request('GET', `/v1/spaces/${res.json().spaces[0].id}/dimensions?month=2026-11`, undefined, s.cookie)).json();
    const strip = (v: unknown) => JSON.stringify(v).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, 'id');
    expect(strip(copy)).toBe(strip(original));
  });
});
