import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { accounts, journalEntries, journalLines } from '../src/db/schema';
import { releaseSchedule } from '../src/accruals/accruals.service';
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
const freshKey = () => `accrual-test-${++keys}-0000`;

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
type Row = { period: string; policyVersion: number; amountMinor: string; accumulatedMinor: string; netBookValueMinor: string; posted: boolean; entryId: string | null };

async function business(email = 'rosa@example.com') {
  const cookie = await signedIn(email);
  const id: string = (await request('POST', '/v1/spaces', { kind: 'business', name: 'Taller Rosa' }, cookie)).json().space.id;
  const list = async (): Promise<Acc[]> => (await request('GET', `/v1/spaces/${id}/accounts`, undefined, cookie)).json().accounts;
  const ids = Object.fromEntries((await list()).filter((a) => a.templateKey).map((a) => [a.templateKey, a.id])) as Record<string, string>;
  const call = (method: 'GET' | 'POST', path: string, body?: unknown, key?: string) => request(method, `/v1/spaces/${id}/${path}`, body, cookie, key);
  const ok = async (method: 'GET' | 'POST', path: string, body?: unknown, key?: string) => {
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


type Item = {
  id: string;
  state: string;
  schedule: { period: string; amountMinor: string; status: string; entryId: string | null }[];
  releasedMinor: string;
  settlement: { settledOn: string; actualMinor: string; reversedMinor: string; reversalEntryId: string | null; actualEntryId: string | null } | null;
  difference: { minor: string; note: string | null } | null;
};

// The test clock reads 2026-11-14.
describe('US-119 accruals that reverse on receipt', () => {
  it('FR-275: a schedule sums exactly to its amount, the centavos left over in the last month', () => {
    const rows = releaseSchedule(100000n, '2026-11', 3);
    expect(rows).toEqual([
      { period: '2026-11', amountMinor: 33333n },
      { period: '2026-12', amountMinor: 33333n },
      { period: '2027-01', amountMinor: 33334n },
    ]);
    for (const [amount, months] of [[1200001n, 12], [7n, 7], [999999999n, 120]] as const) {
      expect(releaseSchedule(amount, '2026-01', months).reduce((s, r) => s + r.amountMinor, 0n)).toBe(amount);
    }
  });

  it('FR-276, AC-27.6: the bill reverses the accrual automatically and linked, and the difference is surfaced, not absorbed', async () => {
    const b = await business();
    const audit = { kind: 'accrual', description: 'Auditoría anual', amountMinor: '3000000', counterAccountId: b.ids.other_expense, recognizedOn: '2026-08-01', firstMonth: '2026-08', months: 3 };
    const { item } = await b.ok('POST', 'accruals', audit, freshKey());
    expect(item).toMatchObject({ state: 'releasing', releasedMinor: '0', settlement: null, difference: null, openingEntryId: null });
    expect(item.schedule.map((r: Item['schedule'][0]) => r.amountMinor)).toEqual(['1000000', '1000000', '1000000']);

    expect((await b.call('POST', 'accruals/release', { through: '2026-11' })).json().error.code).toBe('month_not_over');
    const { run } = await b.ok('POST', 'accruals/release', { through: '2026-10' });
    expect(run).toMatchObject({ totalMinor: '3000000' });
    expect(run.posted).toHaveLength(3);
    expect((await b.ok('POST', 'accruals/release', { through: '2026-10' })).run.posted).toHaveLength(0);
    expect(await b.net('accrued_liabilities')).toBe(-3000000n);
    expect(await b.net('other_expense')).toBe(3000000n);
    let listed: Item = (await b.ok('GET', 'accruals')).items[0];
    expect(listed.state).toBe('awaiting_receipt');

    // The bill comes to RD$34,500, not the RD$30,000 estimated.
    const { item: settled } = await b.ok('POST', `accruals/${item.id}/receipt`, { receivedOn: '2026-11-10', actualMinor: '3450000', paymentAccountId: b.ids.bank });
    expect(settled).toMatchObject({ state: 'settled', settlement: { settledOn: '2026-11-10', actualMinor: '3450000', reversedMinor: '3000000' }, difference: { minor: '450000', note: null } });
    // The reversal is its own entry, linked here, mirroring exactly what was accrued.
    const reversal = await t.db.select().from(journalLines).where(eq(journalLines.entryId, settled.settlement.reversalEntryId)).orderBy(asc(journalLines.lineNo));
    expect(reversal.map((l) => [l.accountId, l.direction, l.amountMinor])).toEqual([
      [b.ids.accrued_liabilities, 'debit', 3000000n],
      [b.ids.other_expense, 'credit', 3000000n],
    ]);
    expect(await b.net('accrued_liabilities')).toBe(0n);
    // The books carry the actual; the RD$4,500 difference is reported on its own, not folded away unseen.
    expect(await b.net('other_expense')).toBe(3450000n);
    const view = await b.ok('GET', 'accruals');
    expect(view.unexplained).toBe(1);

    expect((await b.call('POST', `accruals/${item.id}/receipt`, { receivedOn: '2026-11-10', actualMinor: '1', paymentAccountId: b.ids.bank })).json().error.code).toBe('accrual_settled');
    expect((await b.call('POST', `accruals/${item.id}/explanation`, { note: 'Ok' })).statusCode).toBe(400);
    const explained = (await b.ok('POST', `accruals/${item.id}/explanation`, { note: 'El auditor cobró horas extra por el inventario' })).item;
    expect(explained.difference).toMatchObject({ minor: '450000', note: 'El auditor cobró horas extra por el inventario' });
    expect((await b.ok('GET', 'accruals')).unexplained).toBe(0);
    expect((await b.call('POST', `accruals/${item.id}/explanation`, { note: 'Otra explicación distinta' })).json().error.code).toBe('difference_explained');
    // Nor can the database be talked into rewriting it.
    await expect(t.db.execute(sql`update accrual_items set actual_minor = 3000000 where id = ${item.id}`)).rejects.toThrow();
    await expect(t.db.execute(sql`update accrual_items set difference_note = 'nada' where id = ${item.id}`)).rejects.toThrow();
    listed = (await b.ok('GET', 'accruals')).items[0];
    expect(listed.schedule.every((r) => r.status === 'posted')).toBe(true);
  });

  it('a bill before every month is posted cancels the rest; a bill that never comes leaves the whole estimate as the difference', async () => {
    const b = await business();
    const base = { kind: 'accrual', counterAccountId: b.ids.utilities, recognizedOn: '2026-09-01', firstMonth: '2026-09', months: 4 };
    const { item } = await b.ok('POST', 'accruals', { ...base, description: 'Electricidad', amountMinor: '800000' }, freshKey());
    await b.ok('POST', 'accruals/release', { through: '2026-10' });
    const { item: early } = await b.ok('POST', `accruals/${item.id}/receipt`, { receivedOn: '2026-11-03', actualMinor: '800000', paymentAccountId: b.ids.bank });
    expect(early.schedule.map((r: Item['schedule'][0]) => r.status)).toEqual(['posted', 'posted', 'cancelled', 'cancelled']);
    expect(early).toMatchObject({ settlement: { reversedMinor: '400000' }, difference: null });
    expect(await b.net('accrued_liabilities')).toBe(0n);
    expect(await b.net('utilities')).toBe(800000n);
    // Nothing more is released for it.
    expect((await b.ok('POST', 'accruals/release', { through: '2026-10' })).run.posted).toHaveLength(0);

    const { item: phantom } = await b.ok('POST', 'accruals', { ...base, description: 'Honorarios que no llegaron', amountMinor: '200000', months: 1, firstMonth: '2026-10' }, freshKey());
    await b.ok('POST', 'accruals/release', { through: '2026-10' });
    const { item: never } = await b.ok('POST', `accruals/${phantom.id}/receipt`, { receivedOn: '2026-11-12', actualMinor: '0' });
    expect(never).toMatchObject({ settlement: { actualMinor: '0', actualEntryId: null }, difference: { minor: '-200000' } });
  });

  it('FR-275: a prepayment and deferred income move the money once, then release month by month to exactly their amount', async () => {
    const b = await business();
    const { item: rent } = await b.ok(
      'POST',
      'accruals',
      { kind: 'prepayment', description: 'Alquiler del local, seis meses', amountMinor: '9000001', counterAccountId: b.ids.rent, moneyAccountId: b.ids.bank, recognizedOn: '2026-07-01', firstMonth: '2026-07', months: 6 },
      freshKey(),
    );
    expect(await b.net('prepaid_expenses')).toBe(9000001n);
    expect(await b.net('bank')).toBe(-9000001n);
    const { item: course } = await b.ok(
      'POST',
      'accruals',
      { kind: 'deferred_income', description: 'Curso cobrado por adelantado', amountMinor: '600000', counterAccountId: b.ids.sales, moneyAccountId: b.ids.bank, recognizedOn: '2026-10-01', firstMonth: '2026-10', months: 3 },
      freshKey(),
    );
    await b.ok('POST', 'accruals/release', { through: '2026-10' });
    // Rent: July to October posted; deferred: October earned.
    expect(await b.net('rent')).toBe(6000000n);
    expect(await b.net('prepaid_expenses')).toBe(3000001n);
    expect(await b.net('sales')).toBe(-200000n);
    expect(await b.net('deferred_income')).toBe(-400000n);
    const items: Item[] = (await b.ok('GET', 'accruals')).items;
    expect(items.find((i) => i.id === rent.id)!.state).toBe('releasing');
    expect(items.find((i) => i.id === course.id)!.releasedMinor).toBe('200000');
    // A prepayment has no bill to wait for.
    expect((await b.call('POST', `accruals/${rent.id}/receipt`, { receivedOn: '2026-11-01', actualMinor: '0' })).json().error.code).toBe('not_an_accrual');
    // Released before the money moved: refused.
    const early = await b.call('POST', 'accruals', { kind: 'prepayment', description: 'Seguro', amountMinor: '120000', counterAccountId: b.ids.rent, moneyAccountId: b.ids.bank, recognizedOn: '2026-10-05', firstMonth: '2026-09', months: 12 }, freshKey());
    expect(early.json().error.code).toBe('first_month_before_payment');
    // The database will not release more than the amount, whatever the caller.
    const [release] = await t.db.execute(sql`select entry_id, actor_user_id from accrual_releases where item_id = ${course.id} limit 1`).then((r) => r.rows as { entry_id: string; actor_user_id: string }[]);
    await expect(
      t.db.execute(sql`insert into accrual_releases (space_id, item_id, period, amount_minor, entry_id, actor_user_id) values (${b.id}, ${course.id}, '2030-01', 500000, ${release!.entry_id}, ${release!.actor_user_id})`),
    ).rejects.toThrow();
  });

  it('only real expenses and income, the right money, and the accounts move only by schedule', async () => {
    const b = await business();
    const bad = async (body: Record<string, unknown>) => (await b.call('POST', 'accruals', { kind: 'accrual', description: 'X', amountMinor: '1000', recognizedOn: '2026-11-01', firstMonth: '2026-11', months: 1, ...body }, freshKey())).json().error.code;
    expect(await bad({ counterAccountId: b.ids.sales })).toBe('counter_account_invalid');
    expect(await bad({ counterAccountId: b.ids.depreciation_expense })).toBe('counter_account_invalid');
    expect(await bad({ counterAccountId: b.ids.rent, moneyAccountId: b.ids.bank })).toBe('money_account_invalid');
    expect(await bad({ kind: 'deferred_income', counterAccountId: b.ids.rent, moneyAccountId: b.ids.bank })).toBe('counter_account_invalid');
    expect(await bad({ kind: 'prepayment', counterAccountId: b.ids.rent })).toBe('money_account_invalid');
    expect(await bad({ counterAccountId: b.ids.rent, amountMinor: '5', months: 6 })).toBe('amount_too_small');
    const manual = await b.call(
      'POST',
      'entries',
      { date: '2026-11-01', description: 'A mano', lines: [{ accountId: b.ids.accrued_liabilities, direction: 'credit', amountMinor: '100' }, { accountId: b.ids.rent, direction: 'debit', amountMinor: '100' }] },
      freshKey(),
    );
    expect(manual.json().error.code).toBe('control_account');
  });

  it('a restored copy brings back items, releases and settlements, with the same books', async () => {
    const b = await business();
    const { item } = await b.ok('POST', 'accruals', { kind: 'accrual', description: 'Auditoría', amountMinor: '300000', counterAccountId: b.ids.other_expense, recognizedOn: '2026-09-01', firstMonth: '2026-09', months: 2 }, freshKey());
    await b.ok('POST', 'accruals/release', { through: '2026-10' });
    await b.ok('POST', `accruals/${item.id}/receipt`, { receivedOn: '2026-11-02', actualMinor: '320000', paymentAccountId: b.ids.bank });
    const original = (await b.ok('GET', 'accruals')).items;
    const archive = (await request('POST', `/v1/spaces/${b.id}/export`, {}, b.cookie)).rawPayload;
    const res = await t.app.inject({ method: 'POST', url: '/v1/restore', payload: archive, headers: { cookie: `${SESSION_COOKIE}=${b.cookie}`, 'content-type': 'application/zip' } });
    expect(res.statusCode).toBe(201);
    const copy = (await request('GET', `/v1/spaces/${res.json().spaces[0].id}/accruals`, undefined, b.cookie)).json().items;
    const strip = (xs: Record<string, unknown>[]) => xs.map((x) => JSON.stringify(x).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, 'id'));
    expect(strip(copy)).toEqual(strip(original));
  });
});
