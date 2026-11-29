import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { createTestApp, TestApp } from './test-app';

const PASSWORD = 'clave-segura-2026';
const TOKEN = 'internal-test-token-0123456789';
const internal = { 'x-internal-token': TOKEN };
let t: TestApp;

beforeEach(async () => {
  t = await createTestApp({ INTERNAL_TOKEN: TOKEN });
});
afterEach(async () => {
  await t.close();
});

let keys = 0;
const freshKey = () => `calendar-test-${++keys}-0000`;

function request(method: 'GET' | 'POST', url: string, payload?: unknown, cookie?: string | Record<string, string>, key?: string) {
  const headers: Record<string, string> = typeof cookie === 'object' ? { ...cookie } : cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {};
  if (key) headers['idempotency-key'] = key;
  return t.app.inject({ method, url, ...(payload === undefined ? {} : { payload: payload as object }), headers });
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
  const profile = async (answers: Record<string, string>, effectiveFrom = '2025-01-01', taxId = '131234569') => {
    const d = (await request('POST', `/v1/spaces/${space}/tax-determinations`, answers, cookie, freshKey())).json().determination;
    const res = await request('POST', `/v1/spaces/${space}/tax-profile`, { determinationId: d.id, taxId, effectiveFrom }, cookie);
    if (res.statusCode !== 200) throw new Error(res.body);
  };
  const hire = (startedOn: string) => request('POST', `/v1/spaces/${space}/employees`, { name: 'Ana Pérez', startedOn, monthlySalaryMinor: '3000000', frequency: 'monthly' }, cookie, freshKey());
  const calendar = async (year = 2026) => (await request('GET', `/v1/spaces/${space}/tax-calendar?year=${year}`, undefined, cookie)).json().calendar;
  return { cookie, space, profile, hire, calendar };
}

type Entry = { obligation: string; period: { kind: string; label: string }; statutoryOn: string; dueOn: string; moved: { reason: string; nextWorkingDay: string } | null; prepareBy: string; status: string; rule: { version: number; effectiveFrom: string; effectiveTo: string | null; row: string; value: unknown; sources: { confidence: string }[] } };
const find = (c: { entries: Entry[] }, obligation: string, period: string) => c.entries.find((e) => e.obligation === obligation && e.period.label === period);

// The test clock reads 2026-11-14.
describe('US-088 a calendar of obligations with their statutory dates', () => {
  it('without a confirmed profile nothing is assumed: no entries, and every period says so', async () => {
    const b = await business();
    const c = await b.calendar();
    expect(c.readiness).toEqual({ status: 'unconfirmed' });
    expect(c.entries).toEqual([]);
    expect(c.withoutProfile).toContain('2026-06');
    expect(c.withoutProfile).toContain('2025');
  });

  it('FR-179, FR-181: each entry cites its rule row, version and effective period; the statutory date is apart from the suggested one', async () => {
    const b = await business();
    await b.profile({ legal_form: 'company', regime: 'ordinary', itbis: 'yes' });
    expect((await b.hire('2026-04-01')).statusCode).toBe(201);
    const c = await b.calendar();
    // IT-1 for September is due on Tuesday 20 October; three working days earlier is the suggestion.
    expect(find(c, 'it1', '2026-09')).toMatchObject({
      statutoryOn: '2026-10-20',
      dueOn: '2026-10-20',
      moved: null,
      prepareBy: '2026-10-15',
      status: 'past',
      rule: { version: 1, effectiveFrom: '2019-01-01', effectiveTo: null, row: 'it1DueDay', value: 20 },
    });
    expect(find(c, 'it1', '2026-09')!.rule.sources.map((s) => s.confidence).sort()).toEqual(['secondary', 'unverified']);
    // IR-3 for April falls on Sunday 10 May: it moves to Monday 11 May, and says why.
    expect(find(c, 'ir3', '2026-04')).toMatchObject({ statutoryOn: '2026-05-10', dueOn: '2026-05-11', moved: { reason: 'sunday', nextWorkingDay: '2026-05-11' } });
    // IR-3 only from the month someone was on the payroll.
    expect(find(c, 'ir3', '2026-03')).toBeUndefined();
    expect(find(c, 'f606', '2026-03')).toMatchObject({ statutoryOn: '2026-04-15' });
    expect(find(c, 'f607', '2026-03')).toMatchObject({ statutoryOn: '2026-04-15' });
    // A company's IR-2: 120 days after the fiscal year that closed on 31 December 2025.
    expect(c.entries.find((e: Entry) => e.obligation === 'ir2')).toMatchObject({ period: { kind: 'fiscal_year', label: '2025-01-01/2025-12-31' }, statutoryOn: '2026-04-30' });
    expect(c.entries.some((e: Entry) => e.obligation === 'ir1')).toBe(false);
    // December of last year is due in January; October of this year is still ahead.
    expect(find(c, 'it1', '2025-12')).toMatchObject({ dueOn: '2026-01-20' });
    expect(find(c, 'it1', '2026-10')).toMatchObject({ dueOn: '2026-11-20', status: 'upcoming' });
    expect(c.entries.map((e: Entry) => e.dueOn)).toEqual([...c.entries.map((e: Entry) => e.dueOn)].sort());
  });

  it('applies only what the profile states: an individual not registered for ITBIS has IR-1 and no IT-1; the RST is said to be not covered', async () => {
    const b = await business();
    await b.profile({ legal_form: 'individual', regime: 'ordinary', itbis: 'no' }, '2025-01-01', '00113918254');
    const c = await b.calendar();
    expect(c.entries.some((e: Entry) => e.obligation === 'it1')).toBe(false);
    expect(c.entries.find((e: Entry) => e.obligation === 'ir1')).toMatchObject({ period: { kind: 'year', label: '2025' }, statutoryOn: '2026-03-31', dueOn: '2026-03-31' });

    const rst = await business();
    await rst.profile({ legal_form: 'company', regime: 'rst', itbis: 'yes' });
    const r = await rst.calendar();
    expect(r.entries).toEqual([]);
    expect(r.notCovered).toContainEqual({ period: '2026-05', category: 'company_rst' });
  });

  it('FR-180, AC-17.3: a deadline changed mid-year gives entries from two rule sets, each with its own effective period', async () => {
    const b = await business();
    await b.profile({ legal_form: 'company', regime: 'ordinary', itbis: 'yes' });
    const draft = await request('POST', '/v1/internal/rule-sets', {
      domain: 'tax_deadlines',
      title: 'Fechas límite de la DGII (IT-1 al día 25)',
      effectiveFrom: '2026-07-01',
      effectiveTo: null,
      values: { ir3DueDay: 10, formats606607DueDay: 15, it1DueDay: 25, ir1DueOn: '03-31', ir2DaysAfterClose: 120, nonWorkingDay: 'next_working_day' },
      limitations: 'Solo una prueba.',
      reviewDueOn: '2027-05-01',
    }, internal);
    expect(draft.statusCode).toBe(201);
    const id = draft.json().ruleSet.id;
    for (const k of ['ir3DueDay', 'formats606607DueDay', 'it1DueDay', 'ir1DueOn', 'ir2DaysAfterClose', 'nonWorkingDay']) {
      await request('POST', `/v1/internal/rule-sets/${id}/sources`, { factKey: k, fact: `Fuente de ${k}.`, authority: 'DGII', documentRef: 'Prueba', url: 'https://dgii.gov.do', retrievedOn: '2026-11-14', confidence: 'official' }, internal);
    }
    expect((await request('POST', `/v1/internal/rule-sets/${id}/activate`, undefined, internal)).statusCode).toBe(200);
    const c = await b.calendar();
    // June still follows the earlier set, kept as history; July follows the new one.
    expect(find(c, 'it1', '2026-06')).toMatchObject({ statutoryOn: '2026-07-20', rule: { version: 1, effectiveFrom: '2019-01-01' } });
    expect(find(c, 'it1', '2026-07')).toMatchObject({ statutoryOn: '2026-08-25', rule: { version: 2, effectiveFrom: '2026-07-01', value: 25 } });
  });

  it('is a business’s own', async () => {
    const b = await business();
    const other = await signedIn('luis@example.com');
    expect((await request('GET', `/v1/spaces/${b.space}/tax-calendar?year=2026`, undefined, other)).statusCode).toBe(403);
    expect((await request('GET', `/v1/spaces/${b.space}/tax-calendar?year=26`, undefined, b.cookie)).statusCode).toBe(400);
  });
});
