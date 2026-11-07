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
const freshKey = () => `stmt-test-${++keys}-0000`;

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

async function business(email = 'dona@example.com') {
  const cookie = await signedIn(email);
  const space: string = (await request('POST', '/v1/spaces', { kind: 'business', name: 'Colmado Doña Rosa' }, cookie)).json().space.id;
  const list = async (): Promise<Acc[]> => (await request('GET', `/v1/spaces/${space}/accounts`, undefined, cookie)).json().accounts;
  const ids = Object.fromEntries((await list()).filter((a) => a.templateKey).map((a) => [a.templateKey, a.id])) as Record<string, string>;
  const balance = async (key: string) => (await list()).find((a) => a.id === ids[key])!.balanceMinor;
  const post = (path: string, body: Record<string, unknown>, key?: string) => request('POST', `/v1/spaces/${space}/${path}`, body, cookie, key);
  const get = (path: string) => request('GET', `/v1/spaces/${space}/${path}`, undefined, cookie);
  const importCsv = (csv: string) => post('statement-imports', { accountId: ids.bank, csv, fileName: 'estado-noviembre.csv' });
  const lines = async (state?: string) => (await get(`statement-lines?accountId=${ids.bank}${state ? `&state=${state}` : ''}`)).json().lines as Line[];
  const entries = async () => (await get('entries')).json().entries as { id: string; description: string }[];
  return { cookie, space, ids, balance, post, get, importCsv, lines, entries };
}

type Line = { id: string; postedOn: string; description: string; amountMinor: string; state: string; entryId: string | null; proposal: { entryId: string } | null };

const STATEMENT = [
  'Fecha,Descripción,Referencia,Monto,Balance',
  '03/11/2026,Depósito ventas,DEP-881,25000.00,25000.00',
  '05/11/2026,Pago Edesur,CH-102,-3500.00,21500.00',
  '06/11/2026,Comisión mantenimiento,,-150.00,21350.00',
  '06/11/2026,Comisión mantenimiento,,-150.00,21200.00',
].join('\n');

// The test clock reads 2026-11-14.
describe('US-050 statement import', () => {
  it('AC-09.4: a statement imported twice creates zero entries, and the second import reports every row as already recorded', async () => {
    const b = await business();
    const before = (await b.entries()).length;
    const first = await b.importCsv(STATEMENT);
    expect(first.statusCode).toBe(201);
    expect(first.json().import).toMatchObject({ readableCount: 4, newCount: 4, alreadyRecordedCount: 0, unreadable: [], periodStart: '2026-11-03', periodEnd: '2026-11-06', closingBalanceMinor: '2120000' });
    // FR-100: an import proposes; it never posts.
    expect((await b.entries()).length).toBe(before);
    // Two identical fees on the same day are two movements, not one.
    expect((await b.lines()).map((l) => [l.postedOn, l.amountMinor, l.state])).toEqual([
      ['2026-11-03', '2500000', 'unmatched'],
      ['2026-11-05', '-350000', 'unmatched'],
      ['2026-11-06', '-15000', 'unmatched'],
      ['2026-11-06', '-15000', 'unmatched'],
    ]);

    const second = (await b.importCsv(STATEMENT)).json();
    expect(second.import).toMatchObject({ readableCount: 4, newCount: 0, alreadyRecordedCount: 4 });
    expect(second.rows.every((r: { state: string }) => r.state === 'already_recorded')).toBe(true);
    expect((await b.entries()).length).toBe(before);
    expect(await b.lines()).toHaveLength(4);
  });

  it('AC-09.6: four unreadable rows are named individually, and the readable ones wait for confirmation', async () => {
    const b = await business();
    const csv = [
      'Fecha,Descripción,Monto',
      '03/11/2026,Depósito,25000.00',
      '31/02/2026,Fecha imposible,10.00',
      '04/11/2026,Sin monto,',
      '04/11/2026',
      '05/11/2026,Texto,veinte',
      '06/11/2026,Retiro,-1000.00',
    ].join('\n');
    const result = (await b.importCsv(csv)).json();
    expect(result.import.unreadable.map((u: { line: number; reason: string }) => [u.line, u.reason])).toEqual([
      [3, 'date'],
      [4, 'amount'],
      [5, 'columns'],
      [6, 'amount'],
    ]);
    expect(result.import.readableCount).toBe(2);
    expect((await b.lines('unmatched')).map((l) => l.amountMinor)).toEqual(['2500000', '-100000']);
    // The import stays on record, so the unreadable rows can be found after the page is closed.
    expect((await b.get(`statement-imports?accountId=${b.ids.bank}`)).json().imports[0].unreadable).toHaveLength(4);

    // FR-104: an unreadable row entered by hand joins the others.
    const manual = await b.post('statement-lines', { accountId: b.ids.bank, postedOn: '2026-11-04', description: 'Sin monto', amountMinor: '-50000' });
    expect(manual.statusCode).toBe(201);
    expect(manual.json().line).toMatchObject({ state: 'unmatched', amountMinor: '-50000' });
    expect(await b.lines('unmatched')).toHaveLength(3);
  });

  it('FR-100: proposes an entry already in the books, and posts only when the owner confirms', async () => {
    const b = await business();
    // The Edesur bill was recorded by hand two days before the bank cleared it.
    const posted = await b.post(
      'entries',
      { date: '2026-11-03', description: 'Luz octubre', lines: [{ accountId: b.ids.utilities, direction: 'debit', amountMinor: '350000' }, { accountId: b.ids.bank, direction: 'credit', amountMinor: '350000' }] },
      freshKey(),
    );
    expect(posted.statusCode).toBe(201);
    const entryId = posted.json().entry.id;
    await b.importCsv(STATEMENT);
    const lines = await b.lines();
    const edesur = lines.find((l) => l.amountMinor === '-350000')!;
    expect(edesur.proposal).toMatchObject({ entryId });
    expect(lines.filter((l) => l.proposal).map((l) => l.id)).toEqual([edesur.id]);

    const count = (await b.entries()).length;
    const matched = await b.post(`statement-lines/${edesur.id}/confirm`, { entryId });
    expect(matched.statusCode).toBe(200);
    expect(matched.json().line).toMatchObject({ state: 'matched', entryId });
    expect((await b.entries()).length).toBe(count);

    // Recording the deposit and the fees posts one entry each, from the bank's own line.
    const deposit = lines.find((l) => l.amountMinor === '2500000')!;
    const fees = lines.filter((l) => l.amountMinor === '-15000');
    expect((await b.post(`statement-lines/${deposit.id}/confirm`, { counterAccountId: b.ids.sales })).json().line.state).toBe('recorded');
    for (const fee of fees) await b.post(`statement-lines/${fee.id}/confirm`, { counterAccountId: b.ids.bank_fees });
    expect((await b.entries()).length).toBe(count + 3);
    expect(await b.balance('bank')).toBe('2120000');
    expect(await b.balance('bank_fees')).toBe('30000');
    expect(await b.balance('sales')).toBe('2500000');

    // Confirming twice, or matching an entry already taken or of another amount, is refused.
    expect((await b.post(`statement-lines/${deposit.id}/confirm`, { counterAccountId: b.ids.sales })).json().error.code).toBe('statement_line_confirmed');
    // A wrong match is undone as a link; the entry stays.
    expect((await b.post(`statement-lines/${edesur.id}/unmatch`, {})).json().line).toMatchObject({ state: 'unmatched', entryId: null });
    expect((await b.entries()).length).toBe(count + 3);
    expect((await b.post(`statement-lines/${fees[0]!.id}/unmatch`, {})).json().error.code).toBe('statement_line_not_matched');
    expect((await b.post(`statement-lines/${edesur.id}/confirm`, { entryId: (await b.lines('recorded'))[0]!.entryId })).json().error.code).toBe('match_amount_differs');
  });

  it('refuses to record a bank movement against a control account or nothing at all', async () => {
    const b = await business();
    await b.importCsv(STATEMENT);
    const [deposit] = await b.lines();
    expect((await b.post(`statement-lines/${deposit!.id}/confirm`, { counterAccountId: b.ids.receivables })).json().error.code).toBe('control_account');
    expect((await b.post(`statement-lines/${deposit!.id}/confirm`, { counterAccountId: b.ids.bank })).json().error.code).toBe('transfer_same_account');
    expect((await b.post(`statement-lines/${deposit!.id}/confirm`, {})).statusCode).toBe(400);
    expect((await b.importCsv('a,b\n1,2')).json().error.code).toBe('statement_header_unknown');
    expect((await b.post('statement-imports', { accountId: b.ids.sales, csv: STATEMENT })).json().error.code).toBe('account_not_statement');
  });

  it('FR-102: a reconciliation keeps its variance unresolved until the books agree or it is carried with a reason', async () => {
    const b = await business();
    await b.importCsv(STATEMENT);
    const reconcile = (body: Record<string, unknown>) =>
      b.post('reconciliations', { accountId: b.ids.bank, periodStart: '2026-11-01', periodEnd: '2026-11-06', statementClosingMinor: '2120000', ...body }, freshKey());
    const first = (await reconcile({})).json().reconciliation;
    expect(first).toMatchObject({ statementClosingMinor: '2120000', computedMinor: '0', varianceMinor: '2120000', state: 'unresolved', unmatchedInPeriod: 4 });

    // Record what the bank shows, then check again: the books agree and the variance is gone.
    const lines = await b.lines();
    await b.post(`statement-lines/${lines[0]!.id}/confirm`, { counterAccountId: b.ids.sales });
    await b.post(`statement-lines/${lines[1]!.id}/confirm`, { counterAccountId: b.ids.utilities });
    await b.post(`statement-lines/${lines[2]!.id}/confirm`, { counterAccountId: b.ids.bank_fees });
    const partial = (await b.post(`reconciliations/${first.id}/recheck`, {})).json().reconciliation;
    expect(partial).toMatchObject({ computedMinor: '2135000', varianceMinor: '-15000', state: 'unresolved', unmatchedInPeriod: 1 });

    // Carried with a reason, it is no longer unresolved — but stays in plain sight.
    expect((await b.post(`reconciliations/${first.id}/carry`, { reason: 'other' })).json().error.code).toBe('note_required');
    expect((await b.post(`reconciliations/${first.id}/carry`, { reason: 'under_review' })).json().reconciliation).toMatchObject({ state: 'carried', varianceReason: 'under_review', varianceMinor: '-15000' });

    await b.post(`statement-lines/${lines[3]!.id}/confirm`, { counterAccountId: b.ids.bank_fees });
    expect((await b.post(`reconciliations/${first.id}/recheck`, {})).json().reconciliation).toMatchObject({ varianceMinor: '0', state: 'balanced', varianceReason: null, unmatchedInPeriod: 0 });
    expect((await b.post(`reconciliations/${first.id}/carry`, { reason: 'under_review' })).json().error.code).toBe('reconciliation_balanced');
    expect((await reconcile({})).json().error.code).toBe('reconciliation_exists');
    expect((await b.get(`reconciliations?accountId=${b.ids.bank}`)).json().reconciliations).toHaveLength(1);
  });

  it('belongs to a business', async () => {
    const cookie = await signedIn('ana@example.com');
    const casa: string = (await request('POST', '/v1/spaces', { kind: 'household', name: 'Casa' }, cookie)).json().space.id;
    expect((await request('GET', `/v1/spaces/${casa}/statement-lines?accountId=00000000-0000-4000-8000-000000000000`, undefined, cookie)).json().error.code).toBe('business_only');
  });
});
