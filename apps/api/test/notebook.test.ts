import { eq } from 'drizzle-orm';
import { importRows } from '../src/db/schema';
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
const freshKey = () => `notebook-test-${++keys}-0000`;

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

type Preview = { rows: { row: number; status: string; reason: string | null; possibleDuplicate: { entryId: string } | null }[]; counts: Record<string, number> };

const PAGE = [
  { date: '2026-11-02', description: 'Salario', amountMinor: '4000000', direction: 'in' },
  { date: '2026-11-03', description: 'Café', amountMinor: '5000', direction: 'out' },
  { date: '2026-11-03', description: 'Café', amountMinor: '5000', direction: 'out' },
  { date: '2026-11-04', description: 'Supermercado Nacional', amountMinor: '650000', direction: 'out' },
];

async function notebook(kind: 'personal' | 'business' = 'personal', email = 'ana@example.com') {
  const s = await space(kind, email);
  const cash = s.ids.cash ?? s.ids.cash_register!;
  const preview = async (rows: unknown[], moneyAccountId = cash): Promise<Preview> =>
    (await request('POST', `/v1/spaces/${s.id}/imports/notebook/preview`, { moneyAccountId, rows }, s.cookie)).json().preview;
  const commit = (rows: unknown[], key = freshKey(), moneyAccountId = cash) => request('POST', `/v1/spaces/${s.id}/imports/notebook`, { moneyAccountId, rows }, s.cookie, key);
  const entries = async () => ((await request('GET', `/v1/spaces/${s.id}/entries`, undefined, s.cookie)).json().entries as unknown[]).length;
  const balance = async (id: string) => (await s.list()).find((a) => a.id === id)!.balanceMinor;
  return { ...s, cash, preview, commit, entries, balance };
}

// The test clock reads 2026-11-14.
describe('US-060 a notebook page, brought in', () => {
  it('FR-122, AC-11.3: previews first and writes nothing; written once, the same page brought in again writes nothing', async () => {
    const n = await notebook();
    const before = await n.entries();
    const first = await n.preview(PAGE);
    expect(first.rows.map((r) => r.status)).toEqual(['new', 'new', 'new', 'new']);
    expect(first.counts).toEqual({ new: 4, alreadyRecorded: 0, refused: 0, possibleDuplicates: 0 });
    expect(await n.entries()).toBe(before);

    const saved = await n.commit(PAGE);
    expect(saved.statusCode).toBe(201);
    expect(saved.json().batch).toMatchObject({ source: 'notebook', templateVersion: 'notebook-v1', parseConfidence: 'typed', rowCount: 4, writtenCount: 4, alreadyRecordedCount: 0 });
    // Both coffees are kept: two lines on one page are two movements.
    expect(await n.entries()).toBe(before + 4);
    expect(await n.balance(n.cash)).toBe('3340000');
    expect(await n.balance(n.ids.other_expense!)).toBe('660000');

    // AC-11.3: the same page again — nothing written, every row reported as already there.
    expect((await n.preview(PAGE)).rows.map((r) => r.status)).toEqual(['already_recorded', 'already_recorded', 'already_recorded', 'already_recorded']);
    const again = (await n.commit(PAGE)).json();
    expect(again.batch).toMatchObject({ rowCount: 4, writtenCount: 0, alreadyRecordedCount: 4 });
    expect(await n.entries()).toBe(before + 4);
    // FR-123: each batch is on record, each row traced to its entry.
    const batches = (await request('GET', `/v1/spaces/${n.id}/imports`, undefined, n.cookie)).json().batches;
    expect(batches).toHaveLength(2);
    const rows = await t.db.select().from(importRows).where(eq(importRows.batchId, saved.json().batch.id));
    expect(rows.map((r) => [r.rowNo, r.outcome])).toEqual([
      [1, 'written'],
      [2, 'written'],
      [3, 'written'],
      [4, 'written'],
    ]);
  });

  it('never writes part of a page: any refused row stops the whole page, and each refusal is named', async () => {
    const n = await notebook();
    const before = await n.entries();
    const rows = [
      ...PAGE,
      { date: '2026-11-20', description: 'Todavía no', amountMinor: '100', direction: 'out' },
      { date: '2026-11-05', description: 'Al revés', amountMinor: '100', direction: 'out', categoryAccountId: n.ids.salary },
      { date: '2026-11-05', description: 'Inventada', amountMinor: '100', direction: 'out', categoryAccountId: '00000000-0000-4000-8000-000000000000' },
    ];
    expect((await n.preview(rows)).rows.slice(4).map((r) => [r.row, r.status, r.reason])).toEqual([
      [5, 'refused', 'date_in_future'],
      [6, 'refused', 'category_mismatch'],
      [7, 'refused', 'category_not_found'],
    ]);
    const res = await n.commit(rows);
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatchObject({
      code: 'rows_refused',
      details: {
        rows: [
          { row: 5, reason: 'date_in_future' },
          { row: 6, reason: 'category_mismatch' },
          { row: 7, reason: 'category_not_found' },
        ],
      },
    });
    expect(await n.entries()).toBe(before);
    // A row may name its category; money out to food lands in food.
    await n.commit([{ date: '2026-11-05', description: 'Mercado', amountMinor: '120000', direction: 'out', categoryAccountId: n.ids.food }]);
    expect(await n.balance(n.ids.food!)).toBe('120000');
  });

  it('flags a possible duplicate of what is already in the books, and still lets it through', async () => {
    const n = await notebook();
    const typed = await n.post('entries', {
      date: '2026-11-04',
      description: 'Súper',
      lines: [
        { accountId: n.ids.food, direction: 'debit', amountMinor: '650000' },
        { accountId: n.cash, direction: 'credit', amountMinor: '650000' },
      ],
    });
    const preview = await n.preview(PAGE);
    expect(preview.rows[3]).toMatchObject({ status: 'new', possibleDuplicate: { entryId: typed.entry.id } });
    expect(preview.counts.possibleDuplicates).toBe(1);
    expect((await n.commit(PAGE)).json().batch.writtenCount).toBe(4);
  });

  it('refuses rows dated in a closed month, and answers the same save once', async () => {
    const n = await notebook('business', 'rosa@example.com');
    expect((await request('POST', `/v1/spaces/${n.id}/periods/closes`, { month: '2026-09' }, n.cookie, freshKey())).statusCode).toBe(201);
    const rows = [{ date: '2026-09-20', description: 'Venta de septiembre', amountMinor: '80000', direction: 'in' }];
    expect((await n.preview(rows)).rows[0]).toMatchObject({ status: 'refused', reason: 'period_locked' });
    const ok = [{ date: '2026-10-20', description: 'Venta de octubre', amountMinor: '80000', direction: 'in' }];
    const key = freshKey();
    const first = (await n.commit(ok, key)).json().batch;
    expect((await n.commit(ok, key)).json().batch.id).toBe(first.id);
    // A business has no "other income": money in lands in sales.
    expect(await n.balance(n.ids.sales!)).toBe('80000');
    expect((await request('POST', `/v1/spaces/${n.id}/imports/notebook/preview`, { moneyAccountId: n.ids.sales, rows: ok }, n.cookie)).json().error.code).toBe('account_not_money');
  });
});
