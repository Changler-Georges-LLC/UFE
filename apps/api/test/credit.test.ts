import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { createTestApp, TestApp } from './test-app';

const PASSWORD = 'clave-segura-2026';
const TOKEN = 'internal-test-token-0123456789';
const DAY = 86_400_000;

let t: TestApp;
beforeEach(async () => {
  t = await createTestApp({ INTERNAL_TOKEN: TOKEN });
});
afterEach(async () => {
  await t.close();
});

function request(method: 'GET' | 'POST' | 'DELETE', url: string, payload?: unknown, cookie?: string, headers: Record<string, string> = {}) {
  return t.app.inject({ method, url, ...(payload === undefined ? {} : { payload: payload as object }), headers: { ...(cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {}), ...headers } });
}
async function signedIn(email: string): Promise<string> {
  await request('POST', '/v1/auth/register', { email, password: PASSWORD });
  const job = [...t.mail.jobs].reverse().find((j) => j.kind === 'verify-email' && j.to === email);
  if (job?.kind !== 'verify-email') throw new Error('no verification email');
  await request('POST', '/v1/auth/verify', { token: new URL(job.verifyUrl).searchParams.get('token') });
  return (await request('POST', '/v1/auth/session', { email, password: PASSWORD })).cookies.find((c) => c.name === SESSION_COOKIE)!.value;
}
const again = async (email: string) => (await request('POST', '/v1/auth/session', { email, password: PASSWORD })).cookies.find((c) => c.name === SESSION_COOKIE)!.value;

async function ana() {
  const cookie = await signedIn('ana@example.com');
  const personal: string = (await request('GET', '/v1/spaces', undefined, cookie)).json().spaces[0].id;
  return { cookie, personal };
}
const report = {
  bureau: 'transunion',
  reportDate: '2026-11-10',
  note: 'Lo pedí por el portal.',
  items: [
    { lender: 'Banco Popular', kind: 'credit_card', status: 'current', balanceMinor: '1850000', limitMinor: '5000000' },
    { lender: 'Cooperativa La Unión', kind: 'loan', status: 'late', balanceMinor: '9000000', daysLate: 35 },
  ],
};

// The test clock reads 2026-11-14.
describe('US-112 what my credit report says — recorded by me, explained, never scored', () => {
  it('FR-253, FR-254, AC-25.1: with no agreement with any bureau, a summary can be recorded — labelled as mine, not verified', async () => {
    const a = await ana();
    expect((await request('GET', `/v1/spaces/${a.personal}/credit`, undefined, a.cookie)).json().records).toEqual([]);
    const res = await request('POST', `/v1/spaces/${a.personal}/credit`, report, a.cookie);
    expect(res.statusCode).toBe(201);
    expect(res.json().record).toMatchObject({
      label: 'user_recorded',
      source: 'user_recorded',
      bureau: 'transunion',
      reportDate: '2026-11-10',
      retainUntil: '2027-11-14', // twelve months unless chosen otherwise
      items: [
        { lender: 'Banco Popular', kind: 'credit_card', status: 'current', currency: 'DOP', balanceMinor: '1850000', limitMinor: '5000000', daysLate: null },
        { lender: 'Cooperativa La Unión', kind: 'loan', status: 'late', balanceMinor: '9000000', limitMinor: null, daysLate: 35 },
      ],
    });
    // How to obtain a report is Dominican guidance: a draft until a named professional publishes it (FR-167).
    const guide = (await request('GET', '/v1/internal/guidance', undefined, undefined, { 'x-internal-token': TOKEN })).json().guidance.find((g: { slug: string }) => g.slug === 'reporte-de-credito');
    expect(guide).toMatchObject({ category: 'credit', status: 'draft' });
    expect((await request('GET', '/v1/guidance/reporte-de-credito')).statusCode).toBe(404);
  });

  it('FR-257, AC-25.3: no score, no verdict, no recommendation — none can be sent, none is kept, none exists', async () => {
    const a = await ana();
    expect((await request('POST', `/v1/spaces/${a.personal}/credit`, { ...report, score: 712 }, a.cookie)).statusCode).toBe(400);
    expect((await request('POST', `/v1/spaces/${a.personal}/credit`, { ...report, approved: true }, a.cookie)).statusCode).toBe(400);
    const columns = (await t.db.execute(sql`select column_name from information_schema.columns where table_name in ('credit_records', 'credit_record_items')`)).rows.map((r) => (r as { column_name: string }).column_name);
    for (const c of columns) expect(c).not.toMatch(/score|rating|approv|recommend|verdict/);
    const schema = readFileSync(join(__dirname, '../src/db/schema.ts'), 'utf8');
    expect(schema).not.toMatch(/credit_?score|creditScore/i);
  });

  it('a report is one person’s: personal space only, dated no later than today, its bureau named', async () => {
    const a = await ana();
    const casa: string = (await request('POST', '/v1/spaces', { kind: 'household', name: 'Casa' }, a.cookie)).json().space.id;
    expect((await request('POST', `/v1/spaces/${casa}/credit`, report, a.cookie)).json().error.code).toBe('personal_space_only');
    expect((await request('POST', `/v1/spaces/${a.personal}/credit`, { ...report, reportDate: '2026-11-20' }, a.cookie)).json().error.code).toBe('report_date_future');
    expect((await request('POST', `/v1/spaces/${a.personal}/credit`, { ...report, bureau: 'other' }, a.cookie)).json().error.code).toBe('bureau_name_required');
    expect((await request('POST', `/v1/spaces/${a.personal}/credit`, { ...report, items: [{ ...report.items[0], balanceMinor: '-5' }] }, a.cookie)).statusCode).toBe(400);
    expect((await request('GET', `/v1/spaces/${a.personal}/credit`, undefined, await signedIn('luis@example.com'))).statusCode).toBe(403);
  });

  it('AC-25.2: past its retention a record is not displayable — and the daily run deletes it', async () => {
    const a = await ana();
    const id: string = (await request('POST', `/v1/spaces/${a.personal}/credit`, { ...report, retainMonths: 6 }, a.cookie)).json().record.id;
    t.clock.advance(182 * DAY); // 2027-05-15: past 2027-05-14
    const cookie = await again('ana@example.com');
    expect((await request('GET', `/v1/spaces/${a.personal}/credit`, undefined, cookie)).json().records).toEqual([]);
    const gone = await request('GET', `/v1/spaces/${a.personal}/credit/${id}`, undefined, cookie);
    expect(gone.statusCode).toBe(410);
    expect(gone.json().error.code).toBe('credit_record_expired');
    expect(gone.body).not.toContain('Banco Popular');
    const run = (await request('POST', '/v1/internal/reminders/run', undefined, undefined, { 'x-internal-token': TOKEN })).json();
    expect(run.creditExpired).toBe(1);
    expect((await t.db.execute(sql`select count(*)::int as n from credit_record_items`)).rows[0]).toEqual({ n: 0 });
    expect((await request('GET', `/v1/spaces/${a.personal}/credit/${id}`, undefined, cookie)).statusCode).toBe(404);
  });

  it('a record can be removed whenever the person wants', async () => {
    const a = await ana();
    const id: string = (await request('POST', `/v1/spaces/${a.personal}/credit`, report, a.cookie)).json().record.id;
    expect((await request('DELETE', `/v1/spaces/${a.personal}/credit/${id}`, undefined, a.cookie)).statusCode).toBe(204);
    expect((await request('GET', `/v1/spaces/${a.personal}/credit`, undefined, a.cookie)).json().records).toEqual([]);
  });
});

const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');
type Dispute = { id: string; recordId: string | null; lender: string; status: string; outcome: unknown; waiting: { since: string; party: string; expectedBy: string | null; overdue: boolean } | null; events: { id: string; kind: string; occurredOn: string; party: string | null; summary: string; expectedBy: string | null; document: { filename: string; contentType: string } | null }[] };

/** Ana, with a recorded report and a dispute opened about one of its accounts. */
async function disputed() {
  const a = await ana();
  const record: string = (await request('POST', `/v1/spaces/${a.personal}/credit`, report, a.cookie)).json().record.id;
  const res = await request('POST', `/v1/spaces/${a.personal}/credit/disputes`, { recordId: record, lender: 'Cooperativa La Unión', bureau: 'transunion', claimKind: 'not_mine', claim: 'Ese préstamo no es mío: nunca tuve cuenta en esa cooperativa.', openedOn: '2026-11-14' }, a.cookie);
  expect(res.statusCode).toBe(201);
  return { ...a, record, id: (res.json().dispute as Dispute).id, base: `/v1/spaces/${a.personal}/credit/disputes` };
}
const step = (d: { base: string; id: string; cookie: string }, body: Record<string, unknown>, cookie = d.cookie) => request('POST', `${d.base}/${d.id}/events`, body, cookie);

describe('US-113 a dispute is a timeline — tracked, not hoped for', () => {
  it('FR-256: opened, sent with a reply date, evidence, the reply, the outcome — each dated, in order; silence shows', async () => {
    const d = await disputed();
    let v = (await step(d, { kind: 'sent', occurredOn: '2026-11-14', party: 'bureau', summary: 'Carta de reclamación por el portal.', expectedBy: '2026-11-28' })).json().dispute as Dispute;
    expect(v.waiting).toEqual({ since: '2026-11-14', party: 'bureau', expectedBy: '2026-11-28', overdue: false });

    const up = await t.app.inject({
      method: 'POST',
      url: `${d.base}/${d.id}/evidence`,
      payload: PDF,
      headers: { cookie: `${SESSION_COOKIE}=${d.cookie}`, 'content-type': 'application/pdf', 'x-filename': 'acuse.pdf', 'x-occurred-on': '2026-11-14', 'x-summary': encodeURIComponent('Acuse de recibo') },
    });
    expect(up.statusCode).toBe(201);
    const evidence = (up.json().dispute as Dispute).events.find((e) => e.kind === 'evidence')!;
    expect(evidence).toMatchObject({ summary: 'Acuse de recibo', document: { filename: 'acuse.pdf', contentType: 'application/pdf' } });
    const file = await request('GET', `${d.base}/${d.id}/events/${evidence.id}/file`, undefined, d.cookie);
    expect(file.rawPayload.equals(PDF)).toBe(true);

    t.clock.advance(16 * DAY); // 30 November: no reply by the 28th
    const cookie = await again('ana@example.com');
    v = (await request('GET', d.base, undefined, cookie)).json().disputes[0];
    expect(v.waiting).toMatchObject({ overdue: true });
    v = (await step(d, { kind: 'received', occurredOn: '2026-11-30', party: 'bureau', summary: 'Abrieron una investigación.' }, cookie)).json().dispute;
    expect(v.waiting).toBeNull();

    v = (await request('POST', `${d.base}/${d.id}/outcome`, { outcome: 'corrected', occurredOn: '2026-11-30', summary: 'Retiraron el préstamo del reporte.' }, cookie)).json().dispute;
    expect(v).toMatchObject({ status: 'closed', outcome: { outcome: 'corrected', on: '2026-11-30' } });
    expect(v.events.map((e) => e.kind)).toEqual(['opened', 'sent', 'evidence', 'received', 'outcome']);
    // Settled: only notes from here on.
    expect((await step(d, { kind: 'sent', occurredOn: '2026-11-30', party: 'lender', summary: 'Otra carta.' }, cookie)).json().error.code).toBe('dispute_closed');
    expect((await step(d, { kind: 'note', occurredOn: '2026-11-30', summary: 'Pedir el reporte de nuevo en enero.' }, cookie)).statusCode).toBe(201);
  });

  it('each step is dated sensibly, carries the right fields, and is never rewritten', async () => {
    const d = await disputed();
    expect((await step(d, { kind: 'note', occurredOn: '2026-11-20', summary: 'x' })).json().error.code).toBe('date_future');
    expect((await step(d, { kind: 'note', occurredOn: '2026-11-01', summary: 'x' })).json().error.code).toBe('before_opening');
    expect((await step(d, { kind: 'note', occurredOn: '2026-11-14', summary: 'x', expectedBy: '2026-11-30' })).json().error.code).toBe('expected_only_when_sent');
    expect((await step(d, { kind: 'sent', occurredOn: '2026-11-14', summary: 'x', expectedBy: '2026-11-10' })).json().error.code).toBe('expected_before_sent');
    expect((await step(d, { kind: 'outcome', occurredOn: '2026-11-14', summary: 'x' })).statusCode).toBe(400);
    const bad = await t.app.inject({ method: 'POST', url: `${d.base}/${d.id}/evidence`, payload: Buffer.from('not a pdf'), headers: { cookie: `${SESSION_COOKIE}=${d.cookie}`, 'content-type': 'application/pdf', 'x-occurred-on': '2026-11-14' } });
    expect(bad.statusCode).toBe(415);
    await expect(t.db.execute(sql`update credit_dispute_events set summary = 'otra cosa' where dispute_id = ${d.id}`)).rejects.toThrow();
    await expect(t.db.execute(sql`delete from credit_dispute_events where dispute_id = ${d.id}`)).rejects.toThrow();
  });

  it('a dispute outlives the recorded report it came from — its lender kept when the report is deleted at retention', async () => {
    const d = await disputed();
    await request('DELETE', `/v1/spaces/${d.personal}/credit/${d.record}`, undefined, d.cookie);
    const [v] = (await request('GET', d.base, undefined, d.cookie)).json().disputes as Dispute[];
    expect(v).toMatchObject({ recordId: null, lender: 'Cooperativa La Unión', status: 'open' });
  });

  it('personal only, and someone else’s report cannot be disputed here', async () => {
    const a = await ana();
    const casa: string = (await request('POST', '/v1/spaces', { kind: 'household', name: 'Casa' }, a.cookie)).json().space.id;
    const body = { lender: 'X', claimKind: 'other', claim: 'Algo está mal.', openedOn: '2026-11-14' };
    expect((await request('POST', `/v1/spaces/${casa}/credit/disputes`, body, a.cookie)).json().error.code).toBe('personal_space_only');
    const luis = await signedIn('luis@example.com');
    const luisPersonal: string = (await request('GET', '/v1/spaces', undefined, luis)).json().spaces[0].id;
    const lrec: string = (await request('POST', `/v1/spaces/${luisPersonal}/credit`, report, luis)).json().record.id;
    expect((await request('POST', `/v1/spaces/${a.personal}/credit/disputes`, { ...body, recordId: lrec }, a.cookie)).json().error.code).toBe('credit_record_not_found');
    expect((await request('GET', `/v1/spaces/${a.personal}/credit/disputes`, undefined, luis)).statusCode).toBe(403);
  });
});
