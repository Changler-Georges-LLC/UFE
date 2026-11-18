import { sql } from 'drizzle-orm';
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
const freshKey = () => `claim-test-${++keys}-0000`;
const PDF = Buffer.from('%PDF-1.4\n%prueba\n%%EOF\n', 'latin1');

function request(method: 'GET' | 'POST', url: string, payload?: unknown, cookie?: string, key?: string) {
  return t.app.inject({
    method,
    url,
    ...(payload === undefined ? {} : { payload: payload as object }),
    headers: { ...(cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {}), ...(key ? { 'idempotency-key': key } : {}) },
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

async function business() {
  const cookie = await signedIn('dona@example.com');
  const space: string = (await request('POST', '/v1/spaces', { kind: 'business', name: 'Colmado Doña Rosa' }, cookie)).json().space.id;
  const accounts = (await request('GET', `/v1/spaces/${space}/accounts`, undefined, cookie)).json().accounts as { id: string; templateKey: string | null }[];
  const ids = Object.fromEntries(accounts.filter((a) => a.templateKey).map((a) => [a.templateKey, a.id])) as Record<string, string>;
  const profile = async (itbis: 'yes' | 'no' = 'yes') => {
    const d = (await request('POST', `/v1/spaces/${space}/tax-determinations`, { legal_form: 'company', regime: 'ordinary', itbis }, cookie, freshKey())).json().determination;
    await request('POST', `/v1/spaces/${space}/tax-profile`, { determinationId: d.id, taxId: '131234569', effectiveFrom: '2026-01-01' }, cookie);
  };
  const sell = async (soldOn: string, lines: Record<string, unknown>[], moneyAccountId = ids.cash_register) => {
    const res = await request('POST', `/v1/spaces/${space}/sales`, { kind: 'cash', moneyAccountId, soldOn, lines }, cookie, freshKey());
    if (res.statusCode !== 201) throw new Error(res.body);
    return res.json().sale;
  };
  const supplier = (await request('POST', `/v1/spaces/${space}/suppliers`, { name: 'Distribuidora Corripio', paymentTermsDays: 30 }, cookie, freshKey())).json().supplier;
  const bill = async (billedOn: string, amountMinor: string, reference?: string) => {
    const res = await request('POST', `/v1/spaces/${space}/bills`, { supplierId: supplier.id, billedOn, ...(reference ? { reference } : {}), lines: [{ description: 'Mercancía', amountMinor, expenseAccountId: ids.cost_of_sales, itbis: 'general' }] }, cookie, freshKey());
    if (res.statusCode !== 201) throw new Error(res.body);
    return res.json().bill;
  };
  const open = (body: Record<string, unknown> = {}, key = freshKey()) => request('POST', `/v1/spaces/${space}/tax-claims`, { obligation: 'it1', period: '2026-09', amountMinor: '3600000', startedOn: '2026-10-01', ...body }, cookie, key);
  const report = (claimId: string, body: Record<string, unknown>) => request('POST', `/v1/spaces/${space}/tax-claims/${claimId}/states`, body, cookie);
  const attach = (claimId: string) =>
    t.app.inject({
      method: 'POST',
      url: `/v1/spaces/${space}/tax-claims/${claimId}/documents`,
      payload: PDF,
      headers: { cookie: `${SESSION_COOKIE}=${cookie}`, 'content-type': 'application/pdf', 'x-filename': 'acuse-dgii.pdf', 'x-reported-on': '2026-10-21', 'x-note': encodeURIComponent('Acuse de la solicitud') },
    });
  const list = async () => (await request('GET', `/v1/spaces/${space}/tax-claims`, undefined, cookie)).json().claims;
  return { cookie, space, ids, profile, sell, bill, open, report, attach, list };
}

// The test clock reads 2026-11-14.
describe('US-092 a balance in favour, tracked by the state the taxpayer reports', () => {
  it('FR-193, FR-194: five reported states, forward only, each the taxpayer’s own report, with the document they attached', async () => {
    const b = await business();
    const res = await b.open({ note: 'Saldo a favor de septiembre' }, 'claim-once-0001');
    expect(res.statusCode).toBe(201);
    const claim = res.json().claim;
    expect(claim).toMatchObject({ obligation: 'it1', period: '2026-09', amountMinor: '3600000', state: 'preparing', next: ['submitted'], events: [{ kind: 'state', state: 'preparing', reportedOn: '2026-10-01', reportedBy: 'user', note: 'Saldo a favor de septiembre' }] });
    expect((await b.open({}, 'claim-once-0001')).json().claim.id).toBe(claim.id);

    // Not straight to resolved: it has to be submitted first.
    expect((await b.report(claim.id, { state: 'resolved', reportedOn: '2026-10-20' })).json().error).toMatchObject({ code: 'claim_state_not_next', details: { current: 'preparing', next: ['submitted'] } });
    expect((await b.report(claim.id, { state: 'submitted', reportedOn: '2026-10-20' })).json().claim).toMatchObject({ state: 'submitted', next: ['in_review', 'resolved', 'rejected'] });
    const up = await b.attach(claim.id);
    expect(up.statusCode).toBe(200);
    const doc = up.json().claim.events.find((e: { kind: string }) => e.kind === 'document');
    expect(doc).toMatchObject({ state: 'submitted', reportedOn: '2026-10-21', note: 'Acuse de la solicitud', document: { filename: 'acuse-dgii.pdf', contentType: 'application/pdf' }, reportedBy: 'user' });
    const file = await request('GET', `/v1/spaces/${b.space}/tax-claims/${claim.id}/events/${doc.id}/file`, undefined, b.cookie);
    expect(file.rawPayload.equals(PDF)).toBe(true);
    const reviewed = (await b.report(claim.id, { state: 'in_review', reportedOn: '2026-11-02', note: 'La DGII pidió más documentos, según me dijeron.' })).json().claim;
    expect(reviewed.state).toBe('in_review');
    // Not backwards, not before the last date, not in the future.
    expect((await b.report(claim.id, { state: 'submitted', reportedOn: '2026-11-03' })).json().error.code).toBe('claim_state_not_next');
    expect((await b.report(claim.id, { state: 'resolved', reportedOn: '2026-10-01' })).json().error.code).toBe('date_before_last');
    expect((await b.report(claim.id, { state: 'resolved', reportedOn: '2026-12-01' })).json().error.code).toBe('date_in_future');
    const resolved = (await b.report(claim.id, { state: 'resolved', reportedOn: '2026-11-10' })).json().claim;
    expect(resolved).toMatchObject({ state: 'resolved', next: [] });
    expect(resolved.events.map((e: { kind: string; state: string }) => `${e.kind}:${e.state}`)).toEqual(['state:preparing', 'state:submitted', 'document:submitted', 'state:in_review', 'state:resolved']);
    // FR-194: nothing in it claims the authority received or decided anything — every event is the taxpayer's report.
    expect(resolved.events.every((e: { reportedBy: string }) => e.reportedBy === 'user')).toBe(true);
    expect((await b.report(claim.id, { state: 'rejected', reportedOn: '2026-11-11', reason: 'x' })).json().error.code).toBe('claim_state_not_next');
    await expect(t.db.execute(sql`update tax_claim_events set state = 'resolved' where claim_id = ${claim.id}`)).rejects.toThrow();
  });

  it('FR-196: a rejection keeps the reason the taxpayer gives and the route they name, and nothing else carries one', async () => {
    const b = await business();
    const claim = (await b.open()).json().claim;
    await b.report(claim.id, { state: 'submitted', reportedOn: '2026-10-20' });
    expect((await b.report(claim.id, { state: 'in_review', reportedOn: '2026-10-25', reason: 'no' })).json().error.code).toBe('reason_only_when_rejected');
    expect((await b.report(claim.id, { state: 'rejected', reportedOn: '2026-10-25' })).json().error.code).toBe('reason_required');
    const rejected = (await b.report(claim.id, { state: 'rejected', reportedOn: '2026-10-25', reason: 'Falta el soporte de las compras', disputeRoute: 'Pedir reconsideración a la DGII con un contador' })).json().claim;
    expect(rejected).toMatchObject({ state: 'rejected', next: [] });
    expect(rejected.events.at(-1)).toMatchObject({ state: 'rejected', reason: 'Falta el soporte de las compras', disputeRoute: 'Pedir reconsideración a la DGII con un contador', reportedBy: 'user' });
  });

  it('FR-195, AC-18.3: moved to submitted, there is no ledger entry and no asset', async () => {
    const b = await business();
    const entries = async () => Number(((await t.db.execute(sql`select count(*)::int as n from journal_entries where space_id = ${b.space}`)).rows as { n: number }[])[0]!.n);
    const before = await entries();
    const claim = (await b.open()).json().claim;
    await b.report(claim.id, { state: 'submitted', reportedOn: '2026-10-20' });
    await b.attach(claim.id);
    expect(await entries()).toBe(before);
    const accounts = (await request('GET', `/v1/spaces/${b.space}/accounts`, undefined, b.cookie)).json().accounts as { balanceMinor: string }[];
    expect(accounts.every((a) => a.balanceMinor === '0')).toBe(true);
    expect((await request('GET', `/v1/spaces/${b.space}/assets`, undefined, b.cookie)).json().assets ?? []).toEqual([]);
  });

  it('a claim names a draft of this business only, and is a business’s own', async () => {
    const b = await business();
    expect((await b.open({ draftId: '00000000-0000-4000-8000-000000000000' })).json().error.code).toBe('declaration_draft_not_found');
    expect((await b.open({ amountMinor: '0' })).statusCode).toBe(400);
    expect((await b.open({ startedOn: '2026-12-01' })).json().error.code).toBe('date_in_future');
    const claim = (await b.open()).json().claim;
    const other = await signedIn('luis@example.com');
    expect((await request('GET', `/v1/spaces/${b.space}/tax-claims`, undefined, other)).statusCode).toBe(403);
    expect((await request('POST', `/v1/spaces/${b.space}/tax-claims/${claim.id}/states`, { state: 'submitted', reportedOn: '2026-10-20' }, other)).statusCode).toBe(403);
    expect((await b.list()).map((c: { id: string }) => c.id)).toEqual([claim.id]);
  });
});
