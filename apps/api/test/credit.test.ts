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
