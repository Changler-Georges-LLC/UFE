import { sql } from 'drizzle-orm';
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
const freshKey = () => `close-test-${++keys}-0000`;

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

type Blocker = { kind: string; accountId?: string; templateKey?: string | null; control?: string };

async function october() {
  const b = await space('business');
  // October: a loan into the bank, a cash sale into the register, an invoice still open.
  await b.post('debts', { lender: 'Banco Popular', principalMinor: '20000000', annualRateBps: 1800, startsOn: '2026-10-01', receivedIntoAccountId: b.ids.bank });
  await b.post('sales', { kind: 'cash', moneyAccountId: b.ids.cash_register, soldOn: '2026-10-10', lines: [{ description: 'Arroz', quantity: '10', unitPriceMinor: '8000' }] });
  const customer = (await b.post('customers', { name: 'Ferretería Juan' })).customer.id;
  await b.post('sales', { kind: 'credit', customerId: customer, soldOn: '2026-10-15', lines: [{ description: 'Cemento', quantity: '2', unitPriceMinor: '50000' }] });
  const checklist = async (month = '2026-10') => (await request('GET', `/v1/spaces/${b.id}/periods/close?month=${month}`, undefined, b.cookie)).json().checklist;
  const close = (month = '2026-10', key = freshKey()) => request('POST', `/v1/spaces/${b.id}/periods/closes`, { month }, b.cookie, key);
  return { ...b, checklist, close };
}

// The test clock reads 2026-11-14.
describe('US-054 closing a month', () => {
  it('AC-10.2: an unreconciled account, an uncounted till and an unresolved variance block the close, each named', async () => {
    const b = await october();
    const first = await b.checklist();
    expect(first).toMatchObject({ month: '2026-10', periodStart: '2026-10-01', periodEnd: '2026-10-31', sequence: [], canClose: false, close: null });
    expect(first.checks.map((c: { key: string; ok: boolean }) => [c.key, c.ok])).toEqual([
      ['drafts', true],
      ['reconciled', false],
      ['variances', true],
      ['controls', true],
      ['statements', true],
    ]);
    expect(first.checks[1].blockers).toEqual([
      expect.objectContaining({ kind: 'cash_not_counted', accountId: b.ids.cash_register, templateKey: 'cash_register' }),
      expect.objectContaining({ kind: 'account_not_reconciled', accountId: b.ids.bank, templateKey: 'bank' }),
    ]);

    // The bank's statement says RD$199,990; the books say RD$200,000 — an unresolved variance.
    const rec = (await b.post('reconciliations', { accountId: b.ids.bank, periodStart: '2026-10-01', periodEnd: '2026-10-31', statementClosingMinor: '19999000' })).reconciliation;
    expect(rec.state).toBe('unresolved');
    await b.post('cash-counts', { accountId: b.ids.cash_register, countedMinor: '80000', date: '2026-10-31' });
    const blocked = await b.close();
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().error).toMatchObject({ code: 'close_blocked', details: { blockers: [expect.objectContaining({ kind: 'variance_unresolved', reconciliationId: rec.id, varianceMinor: '-1000' })] } });
    // AC-09.5 / FR-103: the unresolved variance is what blocks, and nothing was locked.
    expect((await b.checklist()).close).toBeNull();

    // Carried with a reason, the variance no longer blocks.
    await b.post(`reconciliations/${rec.id}/carry`, { reason: 'bank_error', note: 'Cargo duplicado, reclamado' });
    expect((await b.checklist()).canClose).toBe(true);
    const closed = await b.close();
    expect(closed.statusCode).toBe(201);
    expect(closed.json().close).toMatchObject({ month: '2026-10', periodEnd: '2026-10-31', reopenedAt: null });
    expect(closed.json().close.statementsHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('AC-10.3: once closed, any entry into the month is refused with a typed error — from every path', async () => {
    const b = await october();
    await b.post('reconciliations', { accountId: b.ids.bank, periodStart: '2026-10-01', periodEnd: '2026-10-31', statementClosingMinor: '20000000' });
    await b.post('cash-counts', { accountId: b.ids.cash_register, countedMinor: '80000', date: '2026-10-31' });
    const key = freshKey();
    const closed = (await b.close('2026-10', key)).json().close;
    // Asking again with the same key returns the same close.
    expect((await b.close('2026-10', key)).json().close.id).toBe(closed.id);

    const manual = await request(
      'POST',
      `/v1/spaces/${b.id}/entries`,
      { date: '2026-10-20', description: 'Ajuste', lines: [{ accountId: b.ids.rent, direction: 'debit', amountMinor: '1000' }, { accountId: b.ids.bank, direction: 'credit', amountMinor: '1000' }] },
      b.cookie,
      freshKey(),
    );
    expect(manual.statusCode).toBe(409);
    expect(manual.json().error).toMatchObject({ code: 'period_locked', details: { lockedThrough: '2026-10-31' } });
    const sale = await request('POST', `/v1/spaces/${b.id}/sales`, { kind: 'cash', moneyAccountId: b.ids.cash_register, soldOn: '2026-10-31', lines: [{ description: 'Arroz', quantity: '1', unitPriceMinor: '8000' }] }, b.cookie, freshKey());
    expect(sale.json().error.code).toBe('period_locked');
    const transfer = await request('POST', `/v1/spaces/${b.id}/transfers`, { fromAccountId: b.ids.bank, toAccountId: b.ids.cash_register, amountMinor: '100', date: '2026-10-05' }, b.cookie, freshKey());
    expect(transfer.json().error.code).toBe('period_locked');
    // The open period still takes entries.
    expect((await request('POST', `/v1/spaces/${b.id}/transfers`, { fromAccountId: b.ids.bank, toAccountId: b.ids.cash_register, amountMinor: '100', date: '2026-11-01' }, b.cookie, freshKey())).statusCode).toBe(201);
  });

  it('FR-109, AC-10.9: a close snapshots its statements, byte for byte; an open month gets its statements labelled unclosed', async () => {
    const b = await october();
    await b.post('reconciliations', { accountId: b.ids.bank, periodStart: '2026-10-01', periodEnd: '2026-10-31', statementClosingMinor: '20000000' });
    await b.post('cash-counts', { accountId: b.ids.cash_register, countedMinor: '80000', date: '2026-10-31' });
    const closed = (await b.close()).json().close;

    const view = (await request('GET', `/v1/spaces/${b.id}/periods/statements?month=2026-10`, undefined, b.cookie)).json();
    expect(view).toMatchObject({ label: 'closed', statementsHash: closed.statementsHash });
    expect(view.statements).toMatchObject({
      month: '2026-10',
      periodEnd: '2026-10-31',
      incomeStatement: { incomeMinor: '180000', expensesMinor: '0', resultMinor: '180000' },
      balanceSheet: { totals: { assetsMinor: '20180000', liabilitiesMinor: '20000000', retainedMinor: '180000' } },
    });
    const snapshot = (await request('GET', `/v1/spaces/${b.id}/periods/closes/${closed.id}/snapshot`, undefined, b.cookie)).json();
    expect(createHash('sha256').update(snapshot.statements).digest('hex')).toBe(closed.statementsHash);

    // November is still running: its statements come labelled, never refused.
    const november = (await request('GET', `/v1/spaces/${b.id}/periods/statements?month=2026-11`, undefined, b.cookie)).json();
    expect(november).toMatchObject({ label: 'unclosed', statementsHash: null, closedAt: null, statements: { periodEnd: '2026-11-14' } });

    // The snapshot cannot be rewritten, even from inside the database.
    await expect(t.db.execute(sql`update period_closes set statements = '{}' where id = ${closed.id}`)).rejects.toThrow();
    await expect(t.db.execute(sql`delete from period_closes where id = ${closed.id}`)).rejects.toThrow();
  });

  it('closes months in order, only once they have ended, and only in a business', async () => {
    const b = await october();
    await b.post('reconciliations', { accountId: b.ids.bank, periodStart: '2026-10-01', periodEnd: '2026-10-31', statementClosingMinor: '20000000' });
    await b.post('cash-counts', { accountId: b.ids.cash_register, countedMinor: '80000', date: '2026-10-31' });
    expect((await b.checklist('2026-11')).sequence).toEqual([{ kind: 'month_not_ended', month: '2026-11' }]);
    await b.close();
    expect((await b.checklist('2026-10')).sequence).toEqual([{ kind: 'month_already_closed', month: '2026-10' }]);
    expect((await b.checklist('2026-09')).sequence).toEqual([{ kind: 'month_already_closed', month: '2026-09' }]);
    expect((await b.close('2026-10')).json().error.code).toBe('close_blocked');
    expect((await request('GET', `/v1/spaces/${b.id}/periods/closes`, undefined, b.cookie)).json().closes).toHaveLength(1);

    const p = await space('personal', 'ana@example.com');
    expect((await request('GET', `/v1/spaces/${p.id}/periods/close?month=2026-10`, undefined, p.cookie)).json().error.code).toBe('business_only');
  });
});

async function join(ownerCookie: string, spaceId: string, email: string, role: string): Promise<string> {
  const memberCookie = await signedIn(email);
  await request('POST', `/v1/spaces/${spaceId}/invitations`, { email, role }, ownerCookie);
  const job = t.mail.jobs.at(-1);
  if (job?.kind !== 'space-invitation') throw new Error('no invitation email');
  const res = await request('POST', '/v1/invitations/accept', { token: new URL(job.acceptUrl).searchParams.get('token') }, memberCookie);
  if (res.statusCode !== 200) throw new Error(`accept failed: ${res.body}`);
  return memberCookie;
}

async function closedOctober() {
  const b = await october();
  await b.post('reconciliations', { accountId: b.ids.bank, periodStart: '2026-10-01', periodEnd: '2026-10-31', statementClosingMinor: '20000000' });
  await b.post('cash-counts', { accountId: b.ids.cash_register, countedMinor: '80000', date: '2026-10-31' });
  const closed = (await b.close()).json().close;
  const snapshot = async (id = closed.id) => (await request('GET', `/v1/spaces/${b.id}/periods/closes/${id}/snapshot`, undefined, b.cookie)).json();
  const reopen = (reason: string, cookie = b.cookie, id = closed.id) => request('POST', `/v1/spaces/${b.id}/periods/closes/${id}/reopen`, { reason }, cookie, freshKey());
  return { ...b, closed, snapshot, reopen };
}

describe('US-055 reopening a closed month', () => {
  it('AC-10.4: reopened with a reason, the original statements stay byte-identical in the snapshot', async () => {
    const b = await closedOctober();
    const before = await b.snapshot();

    expect((await b.reopen('corto')).statusCode).toBe(400);
    const reopened = await b.reopen('Factura de octubre registrada tarde');
    expect(reopened.statusCode).toBe(200);
    expect(reopened.json().close).toMatchObject({ id: b.closed.id, reopenReason: 'Factura de octubre registrada tarde', statementsHash: b.closed.statementsHash });
    expect(reopened.json().close.reopenedAt).not.toBeNull();
    expect(await b.snapshot()).toEqual(before);

    // The month is open again: the late entry goes in, and closing again takes a new snapshot of its own.
    await b.post('entries', {
      date: '2026-10-28',
      description: 'Alquiler de octubre',
      lines: [
        { accountId: b.ids.rent, direction: 'debit', amountMinor: '1500000' },
        { accountId: b.ids.bank, direction: 'credit', amountMinor: '1500000' },
      ],
    });
    const list = await b.checklist();
    expect(list).toMatchObject({ close: null, reopened: [expect.objectContaining({ id: b.closed.id, reopenReason: 'Factura de octubre registrada tarde' })] });
    // The bank moved after its reconciliation: the carried difference must be dealt with before closing again.
    const rec = (await request('GET', `/v1/spaces/${b.id}/reconciliations?accountId=${b.ids.bank}`, undefined, b.cookie)).json().reconciliations[0];
    // Saved as balanced, but October changed since: the checklist compares again and names it.
    expect(rec.state).toBe('balanced');
    expect((await b.close()).json().error).toMatchObject({ code: 'close_blocked', details: { blockers: [expect.objectContaining({ kind: 'variance_unresolved', reconciliationId: rec.id, varianceMinor: '1500000' })] } });
    expect((await b.post(`reconciliations/${rec.id}/recheck`, {})).reconciliation.state).toBe('unresolved');
    await b.post(`reconciliations/${rec.id}/carry`, { reason: 'under_review' });
    const again = (await b.close()).json().close;
    expect(again.id).not.toBe(b.closed.id);
    expect(again.statementsHash).not.toBe(b.closed.statementsHash);
    expect(await b.snapshot()).toEqual(before);
    expect((await request('GET', `/v1/spaces/${b.id}/periods/closes`, undefined, b.cookie)).json().closes).toHaveLength(2);
    expect((await request('GET', `/v1/spaces/${b.id}/periods/statements?month=2026-10`, undefined, b.cookie)).json().statementsHash).toBe(again.statementsHash);
  });

  it('FR-110: only the owner reopens, only the latest close, and only once', async () => {
    const b = await closedOctober();
    const admin = await join(b.cookie, b.id, 'admin@example.com', 'administrator');
    const contributor = await join(b.cookie, b.id, 'caja@example.com', 'contributor');
    expect((await b.reopen('Quiero cambiar algo de octubre', admin)).statusCode).toBe(403);
    expect((await b.reopen('Quiero cambiar algo de octubre', contributor)).statusCode).toBe(403);
    // Closing is for the owner and administrators, not for someone who records sales.
    expect((await request('POST', `/v1/spaces/${b.id}/periods/closes`, { month: '2026-10' }, contributor, freshKey())).statusCode).toBe(403);
    const asAdmin = (await request('GET', `/v1/spaces/${b.id}/periods/close?month=2026-10`, undefined, admin)).json().checklist;
    expect(asAdmin.permissions).toEqual({ close: true, reopen: false });
    expect((await b.checklist()).permissions).toEqual({ close: true, reopen: true });

    expect((await b.reopen('Factura de octubre registrada tarde')).statusCode).toBe(200);
    expect((await b.reopen('Factura de octubre registrada tarde')).json().error.code).toBe('close_already_reopened');
    // The month locks no more.
    const transfer = await request('POST', `/v1/spaces/${b.id}/transfers`, { fromAccountId: b.ids.bank, toAccountId: b.ids.cash_register, amountMinor: '100', date: '2026-10-05' }, b.cookie, freshKey());
    expect(transfer.statusCode).toBe(201);
  });

  it('refuses to reopen a month while a later one stays closed', async () => {
    const b = await space('business');
    const close = async (month: string) => (await request('POST', `/v1/spaces/${b.id}/periods/closes`, { month }, b.cookie, freshKey())).json().close;
    const september = await close('2026-09');
    await close('2026-10');
    const res = await request('POST', `/v1/spaces/${b.id}/periods/closes/${september.id}/reopen`, { reason: 'Revisar septiembre otra vez' }, b.cookie, freshKey());
    expect(res.json().error).toMatchObject({ code: 'later_month_closed', details: { month: '2026-10' } });
  });
});

describe('US-056 what changed after the close', () => {
  it('AC-10.5: a correction after close is a reversal in the open period; the locked statements stay as they were and the correction is listed', async () => {
    const b = await october();
    const rent = await b.post('entries', {
      date: '2026-10-25',
      description: 'Alquiler de octubre',
      lines: [
        { accountId: b.ids.rent, direction: 'debit', amountMinor: '1500000' },
        { accountId: b.ids.bank, direction: 'credit', amountMinor: '1500000' },
      ],
    });
    await b.post('reconciliations', { accountId: b.ids.bank, periodStart: '2026-10-01', periodEnd: '2026-10-31', statementClosingMinor: '18500000' });
    await b.post('cash-counts', { accountId: b.ids.cash_register, countedMinor: '80000', date: '2026-10-31' });
    const closed = (await b.close()).json().close;
    const before = (await request('GET', `/v1/spaces/${b.id}/periods/closes/${closed.id}/snapshot`, undefined, b.cookie)).json();
    expect((await request('GET', `/v1/spaces/${b.id}/periods/statements?month=2026-10`, undefined, b.cookie)).json().changedSinceClose).toEqual([]);
    t.clock.advance(60_000);

    // The rent was recorded twice by mistake: it cannot be undone in October, so it is reversed in November.
    const inOctober = await request('POST', `/v1/spaces/${b.id}/entries/${rent.entry.id}/reversal`, { reason: 'duplicate', date: '2026-10-31' }, b.cookie, freshKey());
    expect(inOctober.json().error.code).toBe('period_locked');
    const reversal = await request('POST', `/v1/spaces/${b.id}/entries/${rent.entry.id}/reversal`, { reason: 'duplicate', note: 'Registrado dos veces' }, b.cookie, freshKey());
    expect(reversal.statusCode).toBe(201);
    expect(reversal.json().entry.date).toBe('2026-11-14');

    const view = (await request('GET', `/v1/spaces/${b.id}/periods/statements?month=2026-10`, undefined, b.cookie)).json();
    expect(view).toMatchObject({ label: 'closed', statementsHash: closed.statementsHash });
    expect(view.statements.incomeStatement.expensesMinor).toBe('1500000');
    expect(view.changedSinceClose).toEqual([
      expect.objectContaining({
        entryId: reversal.json().entry.id,
        kind: 'correction',
        entryDate: '2026-11-14',
        amountMinor: '1500000',
        reversalReason: 'duplicate',
        reversalNote: 'Registrado dos veces',
        original: { entryId: rent.entry.id, entryDate: '2026-10-25', description: 'Alquiler de octubre' },
      }),
    ]);
    // The locked version is byte for byte what it was.
    expect((await request('GET', `/v1/spaces/${b.id}/periods/closes/${closed.id}/snapshot`, undefined, b.cookie)).json()).toEqual(before);
    // An ordinary November entry is not a change to October.
    await b.post('transfers', { fromAccountId: b.ids.bank, toAccountId: b.ids.cash_register, amountMinor: '100', date: '2026-11-14' });
    expect((await request('GET', `/v1/spaces/${b.id}/periods/closes/${closed.id}/changes`, undefined, b.cookie)).json().changes).toHaveLength(1);
  });

  it('lists what was posted into the month while it was reopened, against the close it reopened', async () => {
    const b = await closedOctober();
    await b.reopen('Faltó registrar una compra de octubre');
    t.clock.advance(60_000);
    const late = await b.post('entries', {
      date: '2026-10-30',
      description: 'Compra de octubre registrada tarde',
      lines: [
        { accountId: b.ids.other_expense, direction: 'debit', amountMinor: '25000' },
        { accountId: b.ids.cash_register, direction: 'credit', amountMinor: '25000' },
      ],
    });
    const changes = (await request('GET', `/v1/spaces/${b.id}/periods/closes/${b.closed.id}/changes`, undefined, b.cookie)).json().changes;
    expect(changes).toEqual([expect.objectContaining({ entryId: late.entry.id, kind: 'posted_while_reopened', entryDate: '2026-10-30', original: null })]);
    expect((await request('GET', `/v1/spaces/${b.id}/periods/closes/00000000-0000-4000-8000-000000000000/changes`, undefined, b.cookie)).statusCode).toBe(404);
  });
});

