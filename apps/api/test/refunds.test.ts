import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { journalEntries, refundLines, refunds } from '../src/db/schema';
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
const freshKey = () => `refund-test-${++keys}-0000`;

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

async function setup(email = 'carmen@example.com') {
  const cookie = await signedIn(email);
  const space: string = (await request('GET', '/v1/auth/session', undefined, cookie)).json().activeSpaceId;
  const read = async () =>
    (await request('GET', `/v1/spaces/${space}/accounts`, undefined, cookie)).json().accounts as {
      id: string;
      templateKey: string;
      balanceMinor: string;
    }[];
  const ids = Object.fromEntries((await read()).map((a) => [a.templateKey, a.id]));
  const balances = async () => Object.fromEntries((await read()).map((a) => [a.templateKey, a.balanceMinor]));
  const spend = async (body: Record<string, unknown> = {}) => {
    const res = await request(
      'POST',
      `/v1/spaces/${space}/spending`,
      {
        payee: 'La Sirena',
        spentOn: '2026-11-05',
        paymentAccountId: ids.bank,
        totalMinor: '150000',
        lines: [{ categoryAccountId: ids.food, weight: 1 }],
        ...body,
      },
      cookie,
      freshKey(),
    );
    if (res.statusCode !== 201) throw new Error(res.body);
    return res.json().spend;
  };
  const refund = (body: Record<string, unknown>, key = freshKey()) =>
    request('POST', `/v1/spaces/${space}/refunds`, { refundedOn: '2026-11-12', ...body }, cookie, key);
  const month = async (m = '2026-11') =>
    (await request('GET', `/v1/spaces/${space}/spending/by-category?month=${m}`, undefined, cookie)).json();
  return { cookie, space, ids, balances, spend, refund, month };
}

describe('US-021 a refund reduces its original category, never income', () => {
  it('AC-04.4: RD$500 back on a RD$1,500 purchase leaves the category at RD$1,000 and income unchanged', async () => {
    const s = await setup();
    const purchase = await s.spend();
    const res = await s.refund({ spendId: purchase.id, totalMinor: '50000' });
    expect(res.statusCode).toBe(201);
    const refund = res.json().refund;
    expect(refund).toMatchObject({
      spendId: purchase.id,
      payee: 'La Sirena',
      refundedOn: '2026-11-12',
      depositAccountId: s.ids.bank,
      totalMinor: '50000',
      lines: [{ lineNo: 1, categoryAccountId: s.ids.food, amountMinor: '50000' }],
      reversalEntryId: null,
    });

    const b = await s.balances();
    expect(b.food).toBe('100000');
    expect(b.bank).toBe('-100000');
    for (const income of ['salary', 'freelance_income', 'other_income']) expect(b[income], income).toBe('0');
    const months = (await request('GET', `/v1/spaces/${s.space}/income/months`, undefined, s.cookie)).json();
    expect(months.months.every((m: { recurringMinor: string; nonRecurringMinor: string }) => m.recurringMinor === '0' && m.nonRecurringMinor === '0')).toBe(
      true,
    );

    expect(await s.month()).toEqual({
      month: '2026-11',
      totalMinor: '100000',
      categories: [{ categoryAccountId: s.ids.food, amountMinor: '100000', spentMinor: '150000', refundedMinor: '50000', count: 1 }],
    });
    const after = (await request('GET', `/v1/spaces/${s.space}/spending/${purchase.id}`, undefined, s.cookie)).json().spend;
    expect(after.refundedMinor).toBe('50000');
    expect(after.refunds).toEqual([{ id: refund.id, refundedOn: '2026-11-12', totalMinor: '50000', reversalEntryId: null }]);

    const entry = (await request('GET', `/v1/spaces/${s.space}/entries/${refund.entryId}`, undefined, s.cookie)).json().entry;
    expect(entry.description).toBe('Devolución · La Sirena');
    expect(entry.lines).toEqual([
      { lineNo: 1, accountId: s.ids.bank, direction: 'debit', amountMinor: '50000' },
      { lineNo: 2, accountId: s.ids.food, direction: 'credit', amountMinor: '50000' },
    ]);
  });

  it('comes back where it was paid from: a card refund lowers the debt', async () => {
    const s = await setup();
    const purchase = await s.spend({ paymentAccountId: s.ids.credit_card });
    await s.refund({ spendId: purchase.id, totalMinor: '150000' });
    const b = await s.balances();
    expect(b.credit_card).toBe('0');
    expect(b.food).toBe('0');
  });

  it('on a split purchase, spreads over its categories in proportion, to the cent', async () => {
    const s = await setup();
    const purchase = await s.spend({
      totalMinor: '100000',
      lines: [
        { categoryAccountId: s.ids.food, weight: 1 },
        { categoryAccountId: s.ids.housing, weight: 1 },
        { categoryAccountId: s.ids.education, weight: 1 },
      ],
    });
    const refund = (await s.refund({ spendId: purchase.id, totalMinor: '10000' })).json().refund;
    expect(refund.lines.map((l: { amountMinor: string }) => l.amountMinor)).toEqual(['3334', '3333', '3333']);
  });

  it('can name the category it goes back to, within what was spent there', async () => {
    const s = await setup();
    const purchase = await s.spend({
      totalMinor: '200000',
      lines: [
        { categoryAccountId: s.ids.food, amountMinor: '150000' },
        { categoryAccountId: s.ids.health, amountMinor: '50000' },
      ],
    });
    const ok = await s.refund({ spendId: purchase.id, totalMinor: '50000', lines: [{ categoryAccountId: s.ids.health, amountMinor: '50000' }] });
    expect(ok.statusCode).toBe(201);
    expect((await s.balances()).health).toBe('0');
    const more = await s.refund({ spendId: purchase.id, totalMinor: '100', lines: [{ categoryAccountId: s.ids.health, amountMinor: '100' }] });
    expect(more.json().error).toMatchObject({ code: 'refund_exceeds_original', details: { accountId: s.ids.health, refundableMinor: '0' } });
    const elsewhere = await s.refund({
      spendId: purchase.id,
      totalMinor: '100',
      lines: [{ categoryAccountId: s.ids.transport, amountMinor: '100' }],
    });
    expect(elsewhere.json().error.code).toBe('category_not_in_purchase');
  });

  it('never more than was spent, counting earlier refunds; a reversed refund frees its room again', async () => {
    const s = await setup();
    const purchase = await s.spend();
    const first = (await s.refund({ spendId: purchase.id, totalMinor: '100000' })).json().refund;
    const tooMuch = await s.refund({ spendId: purchase.id, totalMinor: '60000' });
    expect(tooMuch.json().error).toMatchObject({ code: 'refund_exceeds_original', details: { refundableMinor: '50000' } });
    await request('POST', `/v1/spaces/${s.space}/entries/${first.entryId}/reversal`, { reason: 'wrong_amount' }, s.cookie, freshKey());
    expect((await s.refund({ spendId: purchase.id, totalMinor: '60000' })).statusCode).toBe(201);
    const view = (await request('GET', `/v1/spaces/${s.space}/spending/${purchase.id}`, undefined, s.cookie)).json().spend;
    expect(view.refundedMinor).toBe('60000');
    expect(view.refunds).toHaveLength(2);
    expect(view.refunds[0].reversalEntryId).toBeTruthy();
  });

  it('a cancelled purchase has nothing to refund', async () => {
    const s = await setup();
    const purchase = await s.spend();
    await request('POST', `/v1/spaces/${s.space}/entries/${purchase.entryId}/reversal`, { reason: 'duplicate' }, s.cookie, freshKey());
    expect((await s.refund({ spendId: purchase.id, totalMinor: '100' })).json().error.code).toBe('spend_reversed');
  });

  it('a refund in a later month lowers that month’s category', async () => {
    const s = await setup();
    const purchase = await s.spend({ spentOn: '2026-10-28' });
    await s.refund({ spendId: purchase.id, totalMinor: '30000', refundedOn: '2026-11-03' });
    expect((await s.month('2026-10')).categories[0]).toMatchObject({ amountMinor: '150000', refundedMinor: '0' });
    expect(await s.month('2026-11')).toEqual({
      month: '2026-11',
      totalMinor: '-30000',
      categories: [{ categoryAccountId: s.ids.food, amountMinor: '-30000', spentMinor: '0', refundedMinor: '30000', count: 0 }],
    });
  });
});

describe('a refund without its purchase', () => {
  it('needs its category and where the money came back, and still never touches income', async () => {
    const s = await setup();
    const noLines = await s.refund({ totalMinor: '20000', depositAccountId: s.ids.cash });
    expect(noLines.json().error.code).toBe('refund_lines_required');
    const noDeposit = await s.refund({ totalMinor: '20000', lines: [{ categoryAccountId: s.ids.transport, amountMinor: '20000' }] });
    expect(noDeposit.json().error.code).toBe('deposit_required');
    const asIncome = await s.refund({
      totalMinor: '20000',
      depositAccountId: s.ids.cash,
      lines: [{ categoryAccountId: s.ids.salary, amountMinor: '20000' }],
    });
    expect(asIncome.json().error.code).toBe('account_not_expense');
    const ok = await s.refund({
      totalMinor: '20000',
      depositAccountId: s.ids.cash,
      payee: 'Caribe Tours',
      lines: [{ categoryAccountId: s.ids.transport, amountMinor: '20000' }],
    });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().refund).toMatchObject({ spendId: null, payee: 'Caribe Tours' });
    const b = await s.balances();
    expect(b.cash).toBe('20000');
    expect(b.transport).toBe('-20000');
    expect(b.salary).toBe('0');
  });

  it('refuses lines that do not sum, a category twice, an expense as the deposit', async () => {
    const s = await setup();
    const short = await s.refund({
      totalMinor: '20000',
      depositAccountId: s.ids.cash,
      lines: [{ categoryAccountId: s.ids.transport, amountMinor: '10000' }],
    });
    expect(short.json().error.code).toBe('split_mismatch');
    const twice = await s.refund({
      totalMinor: '20000',
      depositAccountId: s.ids.cash,
      lines: [
        { categoryAccountId: s.ids.transport, amountMinor: '10000' },
        { categoryAccountId: s.ids.transport, amountMinor: '10000' },
      ],
    });
    expect(twice.json().error.code).toBe('duplicate_category');
    const intoExpense = await s.refund({
      totalMinor: '20000',
      depositAccountId: s.ids.food,
      lines: [{ categoryAccountId: s.ids.transport, amountMinor: '20000' }],
    });
    expect(intoExpense.json().error.code).toBe('account_not_money');
    expect(await t.db.select().from(refunds)).toHaveLength(0);
  });
});

describe('retries, access and the database', () => {
  it('replays the same key and body; refuses the key with another; lists newest first', async () => {
    const s = await setup();
    const purchase = await s.spend();
    const key = freshKey();
    const a = (await s.refund({ spendId: purchase.id, totalMinor: '1000' }, key)).json().refund;
    const b = (await s.refund({ spendId: purchase.id, totalMinor: '1000' }, key)).json().refund;
    expect(b).toEqual(a);
    expect((await s.refund({ spendId: purchase.id, totalMinor: '2000' }, key)).json().error.code).toBe('idempotency_key_reused');
    await s.refund({ spendId: purchase.id, totalMinor: '500', refundedOn: '2026-11-13' });
    const list = (await request('GET', `/v1/spaces/${s.space}/refunds`, undefined, s.cookie)).json().refunds;
    expect(list.map((r: { totalMinor: string }) => r.totalMinor)).toEqual(['500', '1000']);
  });

  it('outsiders can neither refund nor read; a purchase of another space is not found', async () => {
    const s = await setup();
    const purchase = await s.spend();
    const outsider = await signedIn('pedro@example.com');
    expect(
      (await request('POST', `/v1/spaces/${s.space}/refunds`, { refundedOn: '2026-11-12', spendId: purchase.id, totalMinor: '100' }, outsider, freshKey()))
        .statusCode,
    ).toBe(403);
    expect((await request('GET', `/v1/spaces/${s.space}/refunds`, undefined, outsider)).statusCode).toBe(403);
    const other = await setup('pedro2@example.com');
    expect((await other.refund({ spendId: purchase.id, totalMinor: '100' })).json().error.code).toBe('spend_not_found');
  });

  it('a refund cannot be changed, and its lines must sum to it at commit', async () => {
    const s = await setup();
    const purchase = await s.spend();
    const refund = (await s.refund({ spendId: purchase.id, totalMinor: '1000' })).json().refund;
    const code = (e: { code?: string; cause?: { code?: string } }) => e.cause?.code ?? e.code;
    expect(await t.db.update(refunds).set({ note: 'x' }).then(() => null, code)).toBe('UF002');
    expect(await t.db.delete(refundLines).then(() => null, code)).toBe('UF002');

    const [row] = await t.db.select().from(refunds).where(eq(refunds.id, refund.id));
    const [entry] = await t.db.select().from(journalEntries).where(eq(journalEntries.id, row!.entryId));
    const err = await t.db
      .transaction(async (tx) => {
        const { id: _e, ...entryCopy } = entry!;
        const [e2] = await tx.insert(journalEntries).values({ ...entryCopy, idempotencyKey: 'copy-0000' }).returning();
        await tx.execute(
          sql`insert into journal_lines (entry_id, line_no, account_id, direction, amount_minor)
              select ${e2!.id}, line_no, account_id, direction, amount_minor from journal_lines where entry_id = ${row!.entryId}`,
        );
        const { id: _r, ...refundCopy } = row!;
        const [copy] = await tx.insert(refunds).values({ ...refundCopy, idempotencyKey: 'copy-0001', entryId: e2!.id }).returning();
        await tx.insert(refundLines).values({ refundId: copy!.id, lineNo: 1, categoryAccountId: s.ids.food!, amountMinor: 999n });
      })
      .then(() => null, code);
    expect(err).toBe('UF010');
  });
});
