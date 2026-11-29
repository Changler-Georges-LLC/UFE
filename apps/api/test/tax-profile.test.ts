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
const freshKey = () => `tax-test-${++keys}-0000`;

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

async function business(email = 'dona@example.com') {
  const cookie = await signedIn(email);
  const space: string = (await request('POST', '/v1/spaces', { kind: 'business', name: 'Colmado Doña Rosa' }, cookie)).json().space.id;
  const answer = (body: Record<string, string>, key = freshKey()) => request('POST', `/v1/spaces/${space}/tax-determinations`, body, cookie, key);
  const confirm = (body: Record<string, unknown>) => request('POST', `/v1/spaces/${space}/tax-profile`, body, cookie);
  const summary = async () => (await request('GET', `/v1/spaces/${space}/tax-profile`, undefined, cookie)).json().tax;
  return { cookie, space, answer, confirm, summary };
}

type Step = { question: string; answer: string; rule: { row: string; value: string; sources: { authority: string; confidence: string }[] } | null };

// The test clock reads 2026-11-14.
describe('US-085 a category from a short questionnaire, with its reasoning', () => {
  it('FR-175: each answer is kept with the rule row and the rule set version it was matched to', async () => {
    const b = await business();
    const res = await b.answer({ legal_form: 'company', regime: 'ordinary', itbis: 'yes' });
    expect(res.statusCode).toBe(201);
    const d = res.json().determination;
    expect(d).toMatchObject({ outcome: 'determined', category: 'company_ordinary', itbisRegistered: true, unresolved: null, ruleSet: { version: 1, title: 'Categorías del contribuyente', standing: 'current', signed: false } });
    expect(d.steps.map((s: Step) => [s.question, s.answer, s.rule?.row, s.rule?.value])).toEqual([
      ['legal_form', 'company', 'companyOrdinary', 'ir2'],
      ['regime', 'ordinary', 'companyOrdinary', 'ir2'],
      ['itbis', 'yes', 'itbisRegistered', 'collects'],
    ]);
    // Every rule row carries its sources, labelled as unchecked.
    for (const s of d.steps as Step[]) expect(s.rule!.sources[0]).toMatchObject({ authority: 'DGII', confidence: 'unverified' });
    // Kept as made, and the same request is the same determination.
    expect((await b.answer({ legal_form: 'individual', regime: 'rst', itbis: 'no' }, 'tax-same-0001')).json().determination.category).toBe('individual_rst');
    expect((await b.answer({ legal_form: 'company', regime: 'rst', itbis: 'no' }, 'tax-same-0001')).json().determination.category).toBe('individual_rst');
    await expect(t.db.execute(sql`update tax_determinations set category = 'company_rst' where id = ${d.id}`)).rejects.toThrow();
    await expect(t.db.execute(sql`delete from tax_determination_steps where determination_id = ${d.id}`)).rejects.toThrow();
  });

  it('FR-176: "I don\'t know" is a valid result — indeterminate, naming the question, and nothing to confirm', async () => {
    const b = await business();
    const d = (await b.answer({ legal_form: 'individual', regime: 'unsure', itbis: 'yes' })).json().determination;
    expect(d).toMatchObject({ outcome: 'indeterminate', category: null, unresolved: { question: 'regime', reason: 'unsure' } });
    expect(d.steps.find((s: Step) => s.question === 'regime').rule).toBeNull();
    const refused = await b.confirm({ determinationId: d.id, taxId: '131234569', effectiveFrom: '2026-01-01' });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toMatchObject({ code: 'tax_indeterminate', details: { question: 'regime', reason: 'unsure' } });
    expect((await b.summary()).current).toBeNull();
  });

  it('FR-173, FR-174, FR-177: confirmed from a date, each field stated or confirmed; a change applies forward only', async () => {
    const b = await business();
    const first = (await b.answer({ legal_form: 'individual', regime: 'rst', itbis: 'no' })).json().determination;
    const p = await b.confirm({ determinationId: first.id, taxId: '001-1391825-4', activity: 'Colmado', effectiveFrom: '2026-01-01' });
    expect(p.statusCode).toBe(200);
    expect(p.json().profile).toMatchObject({ taxId: '00113918254', category: 'individual_rst', itbisRegistered: false, activity: 'Colmado', effectiveFrom: '2026-01-01', fieldSources: { taxId: 'stated', category: 'confirmed', itbisRegistered: 'confirmed', activity: 'stated', effectiveFrom: 'stated' } });
    // Confirming again is the same profile.
    expect((await b.confirm({ determinationId: first.id, taxId: '00113918254', effectiveFrom: '2026-01-01' })).json().profile.id).toBe(p.json().profile.id);

    const second = (await b.answer({ legal_form: 'individual', regime: 'ordinary', itbis: 'yes' })).json().determination;
    expect((await b.confirm({ determinationId: second.id, taxId: '00113918254', effectiveFrom: '2026-01-01' })).json().error.code).toBe('tax_profile_backdated');
    expect((await b.confirm({ determinationId: second.id, taxId: '00113918254', effectiveFrom: '2026-12-01' })).statusCode).toBe(200);
    const s = await b.summary();
    // Today (14 November) the January profile is in force; December's is recorded and waits.
    expect(s.current).toMatchObject({ category: 'individual_rst', effectiveFrom: '2026-01-01' });
    expect(s.history.map((h: { category: string }) => h.category)).toEqual(['individual_ordinary', 'individual_rst']);
    expect(s.latest.id).toBe(second.id);
    await expect(t.db.execute(sql`update tax_profiles set category = 'company_rst' where space_id = ${b.space}`)).rejects.toThrow();
  });

  it('a mistyped identifier is caught; the profile is a business’s own', async () => {
    const b = await business();
    const d = (await b.answer({ legal_form: 'company', regime: 'ordinary', itbis: 'yes' })).json().determination;
    expect((await b.confirm({ determinationId: d.id, taxId: '131234560', effectiveFrom: '2026-01-01' })).json().error.code).toBe('tax_id_check_digit');
    expect((await b.confirm({ determinationId: d.id, taxId: '12345', effectiveFrom: '2026-01-01' })).statusCode).toBe(400);
    expect((await b.answer({ legal_form: 'company', regime: 'maybe', itbis: 'yes' })).statusCode).toBe(400);
    const other = await signedIn('luis@example.com');
    expect((await request('GET', `/v1/spaces/${b.space}/tax-profile`, undefined, other)).statusCode).toBe(403);
    expect((await request('POST', `/v1/spaces/${b.space}/tax-determinations`, { legal_form: 'company', regime: 'ordinary', itbis: 'yes' }, other, freshKey())).statusCode).toBe(403);
  });
});

describe('US-086 an honest "I cannot determine this", and no calculation without a confirmed profile', () => {
  async function selling() {
    const b = await business();
    const accounts = (await request('GET', `/v1/spaces/${b.space}/accounts`, undefined, b.cookie)).json().accounts as { id: string; templateKey: string | null }[];
    const cash = accounts.find((a) => a.templateKey === 'cash_register')!.id;
    const sell = (soldOn: string, itbis?: string) =>
      request('POST', `/v1/spaces/${b.space}/sales`, { kind: 'cash', moneyAccountId: cash, soldOn, lines: [{ description: 'Cemento', quantity: '1', unitPriceMinor: '100000', ...(itbis ? { itbis } : {}) }] }, b.cookie, freshKey());
    return { ...b, sell };
  }

  it('AC-16.4: never confirmed — charging ITBIS is refused with a request to confirm; a sale without it is not', async () => {
    const b = await selling();
    expect((await b.summary()).readiness).toEqual({ status: 'unconfirmed' });
    const refused = await b.sell('2026-11-10', 'general');
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toMatchObject({ code: 'tax_profile_unconfirmed', details: { day: '2026-11-10' } });
    expect((await b.sell('2026-11-10')).statusCode).toBe(201);
    expect((await b.sell('2026-11-10', 'exempt')).statusCode).toBe(201);
    // A determined questionnaire not yet confirmed is still not a profile.
    await b.answer({ legal_form: 'company', regime: 'ordinary', itbis: 'yes' });
    expect((await b.sell('2026-11-10', 'general')).json().error.code).toBe('tax_profile_unconfirmed');
  });

  it('AC-16.1, FR-176: indeterminate — refused, naming the unresolved question and the official channel', async () => {
    const b = await selling();
    await b.answer({ legal_form: 'company', regime: 'unsure', itbis: 'yes' });
    expect((await b.summary()).readiness).toEqual({ status: 'indeterminate', question: 'regime', reason: 'unsure' });
    const refused = await b.sell('2026-11-10', 'general');
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toMatchObject({ code: 'tax_indeterminate', details: { question: 'regime', reason: 'unsure', channel: 'dgii' } });
  });

  it('AC-16.3, FR-178: a change mid-period applies forward; earlier sales keep the profile then in force', async () => {
    const b = await selling();
    const first = (await b.answer({ legal_form: 'company', regime: 'ordinary', itbis: 'yes' })).json().determination;
    const january = (await b.confirm({ determinationId: first.id, taxId: '131234569', effectiveFrom: '2026-01-01' })).json().profile;
    expect((await b.summary()).readiness).toEqual({ status: 'ready', profileId: january.id });
    const before = (await b.sell('2026-11-05', 'general')).json().sale;
    expect(before).toMatchObject({ itbisMinor: '18000', taxProfileId: january.id });

    // From 10 November the business is no longer registered for ITBIS.
    const second = (await b.answer({ legal_form: 'company', regime: 'ordinary', itbis: 'no' })).json().determination;
    await b.confirm({ determinationId: second.id, taxId: '131234569', effectiveFrom: '2026-11-10' });
    const refused = await b.sell('2026-11-12', 'general');
    expect(refused.json().error).toMatchObject({ code: 'itbis_not_registered', details: { effectiveFrom: '2026-11-10' } });
    // A sale dated before the change still uses the profile then in force.
    expect((await b.sell('2026-11-06', 'general')).json().sale.taxProfileId).toBe(january.id);
    // And the earlier sale is unchanged.
    const again = (await request('GET', `/v1/spaces/${b.space}/sales/${before.id}`, undefined, b.cookie)).json().sale;
    expect(again).toMatchObject({ itbisMinor: '18000', taxProfileId: january.id });
  });

  it('a sale dated before the first profile starts is refused, and says when it starts', async () => {
    const b = await selling();
    const d = (await b.answer({ legal_form: 'company', regime: 'ordinary', itbis: 'yes' })).json().determination;
    await b.confirm({ determinationId: d.id, taxId: '131234569', effectiveFrom: '2026-11-01' });
    expect((await b.sell('2026-10-30', 'general')).json().error).toMatchObject({ code: 'tax_profile_unconfirmed', details: { day: '2026-10-30', startsOn: '2026-11-01' } });
    expect((await b.sell('2026-11-02', 'general')).statusCode).toBe(201);
  });
});

describe('US-087 an accountant can disagree with a specific step', () => {
  it('AC-16.2: every answer and its rule row are visible, and one answer is changed as a new, linked determination', async () => {
    const b = await business();
    const first = (await b.answer({ legal_form: 'company', regime: 'unsure', itbis: 'yes' })).json().determination;
    const opened = (await request('GET', `/v1/spaces/${b.space}/tax-determinations/${first.id}`, undefined, b.cookie)).json().determination;
    expect(opened.steps.map((s: Step) => [s.question, s.answer, s.rule?.row ?? null])).toEqual([
      ['legal_form', 'company', null],
      ['regime', 'unsure', null],
      ['itbis', 'yes', 'itbisRegistered'],
    ]);
    expect(opened).toMatchObject({ revises: null, revisedBy: [] });

    // The accountant knows the business is in the RST: only that step changes.
    const revise = (body: Record<string, string>, key = freshKey()) => request('POST', `/v1/spaces/${b.space}/tax-determinations/${first.id}/revise`, body, b.cookie, key);
    const res = await revise({ question: 'regime', answer: 'rst' }, 'tax-revise-0001');
    expect(res.statusCode).toBe(201);
    const second = res.json().determination;
    expect(second).toMatchObject({ outcome: 'determined', category: 'company_rst', itbisRegistered: true, revises: { id: first.id, question: 'regime', previousAnswer: 'unsure' } });
    expect(second.steps.map((s: Step) => [s.question, s.answer, s.rule?.row])).toEqual([
      ['legal_form', 'company', 'companyRst'],
      ['regime', 'rst', 'companyRst'],
      ['itbis', 'yes', 'itbisRegistered'],
    ]);
    // The same request again is the same revision.
    expect((await revise({ question: 'regime', answer: 'rst' }, 'tax-revise-0001')).json().determination.id).toBe(second.id);
    // The original stays as it was, and points to what revised it.
    const after = (await request('GET', `/v1/spaces/${b.space}/tax-determinations/${first.id}`, undefined, b.cookie)).json().determination;
    expect(after).toMatchObject({ outcome: 'indeterminate', unresolved: { question: 'regime' }, revisedBy: [{ id: second.id, question: 'regime' }] });
    expect((await b.summary()).latest.id).toBe(second.id);
    // The revision is confirmable like any determination.
    expect((await b.confirm({ determinationId: second.id, taxId: '131234569', effectiveFrom: '2026-01-01' })).json().profile.category).toBe('company_rst');
  });

  it('refuses an answer that is not one of the question’s, or the one already given; and is the business’s own', async () => {
    const b = await business();
    const d = (await b.answer({ legal_form: 'company', regime: 'ordinary', itbis: 'yes' })).json().determination;
    const revise = (body: Record<string, string>, cookie = b.cookie) => request('POST', `/v1/spaces/${b.space}/tax-determinations/${d.id}/revise`, body, cookie, freshKey());
    expect((await revise({ question: 'regime', answer: 'yes' })).statusCode).toBe(400);
    expect((await revise({ question: 'nope', answer: 'rst' })).statusCode).toBe(400);
    expect((await revise({ question: 'regime', answer: 'ordinary' })).json().error.code).toBe('tax_answer_unchanged');
    const other = await signedIn('ana@example.com');
    expect((await request('GET', `/v1/spaces/${b.space}/tax-determinations/${d.id}`, undefined, other)).statusCode).toBe(403);
    expect((await revise({ question: 'regime', answer: 'rst' }, other)).statusCode).toBe(403);
    expect((await request('GET', `/v1/spaces/${b.space}/tax-determinations/00000000-0000-4000-8000-000000000000`, undefined, b.cookie)).statusCode).toBe(404);
  });
});
