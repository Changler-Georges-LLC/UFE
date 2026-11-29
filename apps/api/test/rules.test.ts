import { calculateRule } from '@ufe/shared';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RulesService } from '../src/rules/rules.service';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { createTestApp, TestApp } from './test-app';

const TOKEN = 'internal-test-token-0123456789';
const DAY = 86_400_000;
const internal = { 'x-internal-token': TOKEN };

let t: TestApp;

beforeEach(async () => {
  t = await createTestApp({ INTERNAL_TOKEN: TOKEN });
});
afterEach(async () => {
  await t.close();
});

const request = (method: 'GET' | 'POST', url: string, payload?: unknown, headers: Record<string, string> = {}) =>
  t.app.inject({ method, url, ...(payload === undefined ? {} : { payload: payload as object }), headers });

type R = { id: string; domain: string; version: number; status: string; standing: string; effectiveFrom: string; effectiveTo: string | null; values: Record<string, unknown>; reviewer: unknown; supersededBy: string | null; sources: { factKey: string; confidence: string; url: string | null }[] };
const codeOf = (e: { getResponse?: () => { error: { code: string } } }) => e.getResponse?.().error.code;
const published = async () => (await request('GET', '/v1/rule-sets')).json().ruleSets as R[];

const draftItbis = (overrides: Record<string, unknown> = {}) => ({
  domain: 'itbis',
  title: 'ITBIS corregido',
  effectiveFrom: '2026-01-01',
  effectiveTo: null,
  values: { generalRateBp: 1800, reducedRateBp: 1600 },
  limitations: 'Solo una prueba.',
  reviewDueOn: '2027-05-01',
  ...overrides,
});
const source = (factKey: string) => ({ factKey, fact: `Fuente de ${factKey}.`, authority: 'DGII', documentRef: 'Código Tributario', url: 'https://dgii.gov.do', retrievedOn: '2026-11-14', confidence: 'official' });

// The test clock reads 2026-11-14.
describe('US-101 every rule has a source, a version and a review date', () => {
  it('FR-219, FR-221: the seeded sets are in force, each figure cited, none signed yet', async () => {
    const sets = await published();
    expect(sets.map((s) => `${s.domain} v${s.version}`).sort()).toEqual(['christmas_salary v1', 'christmas_salary v2', 'isr_salaried v1', 'isr_salaried v2', 'itbis v1', 'tax_applicability v1', 'tax_deadlines v1', 'tss_contributions v1']);
    for (const s of sets) {
      expect(s.status).toBe('active');
      expect(s.standing).toBe('current');
      expect(s.reviewer).toBeNull();
      const cited = new Set(s.sources.map((x) => x.factKey));
      for (const k of Object.keys(s.values)) expect(cited.has(k), `${s.domain} ${k}`).toBe(true);
    }
    const isr = sets.find((s) => s.domain === 'isr_salaried' && s.version === 1)!;
    expect(isr.values.exemptAnnualMinor).toBe('41622000');
    expect(isr.sources.find((x) => x.factKey === 'brackets')!.confidence).toBe('official');
    expect((await request('GET', `/v1/rule-sets?domain=tss_contributions`)).json().ruleSets).toHaveLength(1);
    expect((await request('GET', `/v1/rule-sets/${isr.id}`)).json().ruleSet.title).toBe('ISR de asalariados 2026');
  });

  it('effective dates choose the version: 2026 and 2027 each calculate from their own scale', async () => {
    const rules = t.app.get(RulesService);
    expect((await rules.forCalculation('isr_salaried', '2026-12-31')).version).toBe(1);
    expect((await rules.forCalculation('isr_salaried', '2027-01-01')).version).toBe(2);
    const missing = await rules.forCalculation('tss_contributions', '2026-01-15').catch(codeOf);
    expect(missing).toBe('rule_set_missing');
  });

  it('AC-21.5: a figure with no source is not put in force — not by the API, not by the database', async () => {
    const created = await request('POST', '/v1/internal/rule-sets', draftItbis(), internal);
    expect(created.statusCode).toBe(201);
    const id = created.json().ruleSet.id;
    expect(created.json().ruleSet.version).toBe(2);
    await request('POST', `/v1/internal/rule-sets/${id}/sources`, source('generalRateBp'), internal);
    const refused = await request('POST', `/v1/internal/rule-sets/${id}/activate`, undefined, internal);
    expect(refused.statusCode).toBe(422);
    expect(refused.json().error.code).toBe('rule_uncited');
    expect(refused.json().error.details.uncited).toEqual(['reducedRateBp']);
    await expect(t.db.execute(sql`update rule_sets set status = 'active', activated_at = now() where id = ${id}`)).rejects.toThrow();

    // A figure the domain does not have, or a source for a figure the set does not hold, is refused.
    expect((await request('POST', '/v1/internal/rule-sets', draftItbis({ values: { generalRateBp: 1800, vatRate: 1 } }), internal)).json().error.code).toBe('unknown_fact');
    expect((await request('POST', `/v1/internal/rule-sets/${id}/sources`, source('vatRate'), internal)).json().error.code).toBe('unknown_fact');
  });

  it('FR-225, AC-21.3: a correction supersedes the version it overlaps; the old one replays exactly and calculates nothing new', async () => {
    const before = (await published()).find((s) => s.domain === 'itbis')!;
    const id = (await request('POST', '/v1/internal/rule-sets', draftItbis(), internal)).json().ruleSet.id;
    for (const k of ['generalRateBp', 'reducedRateBp']) await request('POST', `/v1/internal/rule-sets/${id}/sources`, source(k), internal);
    const activated = await request('POST', `/v1/internal/rule-sets/${id}/activate`, undefined, internal);
    expect(activated.statusCode).toBe(200);
    expect(activated.json().ruleSet.standing).toBe('current');

    const rules = t.app.get(RulesService);
    expect((await rules.forCalculation('itbis', '2026-11-14')).id).toBe(id);
    const replay = await rules.forReplay(before.id);
    expect(replay.standing).toBe('superseded');
    expect(replay.supersededBy).toBe(id);
    expect(replay.values).toEqual(before.values);
    expect(replay.sources).toEqual(before.sources);
    // In force, a set is history: no edits, no new sources, no deletion.
    expect((await request('POST', `/v1/internal/rule-sets/${id}/sources`, source('generalRateBp'), internal)).json().error.code).toBe('rule_set_in_force');
    await expect(t.db.execute(sql`update rule_sets set values = '{"generalRateBp":1}' where id = ${id}`)).rejects.toThrow();
    await expect(t.db.execute(sql`delete from rule_sources where rule_set_id = ${id}`)).rejects.toThrow();
    await expect(t.db.execute(sql`delete from rule_sets where id = ${id}`)).rejects.toThrow();
    await expect(t.db.execute(sql`update rule_sets set status = 'active' where id = ${before.id}`)).rejects.toThrow();
  });

  it('FR-226, AC-21.4: a withdrawn version is never put back in force', async () => {
    const itbis = (await published()).find((s) => s.domain === 'itbis')!;
    const out = await request('POST', `/v1/internal/rule-sets/${itbis.id}/withdraw`, { reason: 'La tasa citada resultó incorrecta.' }, internal);
    expect(out.json().ruleSet.standing).toBe('withdrawn');
    expect((await request('POST', `/v1/internal/rule-sets/${itbis.id}/activate`, undefined, internal)).json().error.code).toBe('rule_set_withdrawn');
    expect((await request('POST', `/v1/internal/rule-sets/${itbis.id}/withdraw`, { reason: 'Otra vez, por si acaso.' }, internal)).json().error.code).toBe('rule_set_withdrawn');
    await expect(t.db.execute(sql`update rule_sets set status = 'active', withdrawn_at = null, withdrawn_reason = null where id = ${itbis.id}`)).rejects.toThrow();
    expect((await t.app.get(RulesService).forCalculation('itbis', '2026-11-14').catch(codeOf))).toBe('rule_set_missing');
  });

  it('FR-220, AC-21.1: past its review date a set refuses new calculations and shows as due for review', async () => {
    t.clock.advance(100 * DAY); // 2027-02-22, past the seeded review date of 2027-02-15
    const refused = await t.app.get(RulesService).forCalculation('isr_salaried', '2027-02-01').catch(codeOf);
    expect(refused).toBe('rule_set_review_due');
    expect((await published()).every((s) => s.standing === 'review_due')).toBe(true);
  });

  it('the editors’ side needs the internal token; drafts reach no one', async () => {
    expect((await request('GET', '/v1/internal/rule-sets')).statusCode).toBe(401);
    const id = (await request('POST', '/v1/internal/rule-sets', draftItbis(), internal)).json().ruleSet.id;
    expect((await request('GET', `/v1/rule-sets/${id}`)).statusCode).toBe(404);
    expect((await published()).some((s) => s.id === id)).toBe(false);
  });
});

const signature = (factKeys: string[], overrides: Record<string, unknown> = {}) => ({
  reviewerName: 'Revisora de prueba',
  reviewerCredential: 'Contadora pública autorizada, matrícula de prueba',
  scope: 'Comparé cada tasa con la resolución citada; no revisé el método mensual.',
  factKeys,
  reviewedOn: '2026-11-14',
  reviewDueOn: '2027-05-14',
  ...overrides,
});

describe('US-102 a reviewer signs a narrow scope, in their own words', () => {
  const itbis = async () => (await published()).find((s) => s.domain === 'itbis')!;
  const sign = (id: string, body: unknown) => request('POST', `/v1/internal/rule-sets/${id}/reviews`, body, internal);

  it('a partial review signs only the figures it names; the set stays unsigned and keeps its review date', async () => {
    const set = await itbis();
    const res = await sign(set.id, signature(['generalRateBp']));
    expect(res.statusCode).toBe(201);
    const view = res.json().ruleSet;
    expect(view.reviewer).toBeNull();
    expect(view.unsignedFacts).toEqual(['reducedRateBp']);
    expect(view.reviewDueOn).toBe('2027-02-15');
    expect(view.reviews).toHaveLength(1);
    expect(view.reviews[0]).toMatchObject({ scope: 'Comparé cada tasa con la resolución citada; no revisé el método mensual.', complete: false });
    const bySource = (k: string) => view.sources.filter((x: { factKey: string }) => x.factKey === k).map((x: { reviewerName: string | null }) => x.reviewerName);
    expect(bySource('generalRateBp').every((n: string | null) => n === 'Revisora de prueba')).toBe(true);
    expect(bySource('reducedRateBp').every((n: string | null) => n === null)).toBe(true);
  });

  it('FR-219, FR-220: a review covering every figure signs the set and moves its review date; a stale set calculates again', async () => {
    t.clock.advance(100 * DAY); // 2027-02-22: past the seeded review date
    const rules = t.app.get(RulesService);
    expect(await rules.forCalculation('itbis', '2027-02-22').catch(codeOf)).toBe('rule_set_review_due');
    const set = await itbis();
    const view = (await sign(set.id, signature(['generalRateBp', 'reducedRateBp'], { reviewedOn: '2027-02-20', reviewDueOn: '2027-08-20' }))).json().ruleSet;
    expect(view.reviewer).toEqual({ name: 'Revisora de prueba', credential: 'Contadora pública autorizada, matrícula de prueba', reviewedOn: '2027-02-20' });
    expect(view.unsignedFacts).toEqual([]);
    expect(view.reviewDueOn).toBe('2027-08-20');
    expect(view.standing).toBe('current');
    expect((await rules.forCalculation('itbis', '2027-02-22')).id).toBe(set.id);
  });

  it('a late signature of an older review does not undo a newer one', async () => {
    const set = await itbis();
    await sign(set.id, signature(['generalRateBp', 'reducedRateBp'], { reviewedOn: '2026-11-10', reviewDueOn: '2027-06-10' }));
    const late = (await sign(set.id, signature(['generalRateBp', 'reducedRateBp'], { reviewerName: 'Otro revisor de prueba', reviewedOn: '2026-10-01', reviewDueOn: '2027-01-01' }))).json().ruleSet;
    expect(late.reviewer.reviewedOn).toBe('2026-11-10');
    expect(late.reviewDueOn).toBe('2027-06-10');
    expect(late.reviews.map((v: { reviewedOn: string }) => v.reviewedOn)).toEqual(['2026-11-10', '2026-10-01']);
  });

  it('refusals: another set’s figure, a day still to come, a due date before the review, a scope too thin to mean anything, a set out of force', async () => {
    const set = await itbis();
    expect((await sign(set.id, signature(['exemptAnnualMinor']))).json().error.code).toBe('unknown_fact');
    expect((await sign(set.id, signature(['generalRateBp'], { reviewedOn: '2026-11-20' }))).json().error.code).toBe('validation_failed');
    expect((await sign(set.id, signature(['generalRateBp'], { reviewDueOn: '2026-11-14' }))).json().error.code).toBe('validation_failed');
    expect((await sign(set.id, signature(['generalRateBp'], { scope: 'Revisado.' }))).statusCode).toBe(400);
    await request('POST', `/v1/internal/rule-sets/${set.id}/withdraw`, { reason: 'Retirada para la prueba de firmas.' }, internal);
    expect((await sign(set.id, signature(['generalRateBp']))).json().error.code).toBe('rule_set_withdrawn');
    expect((await request('POST', `/v1/rule-sets/${set.id}/reviews`, signature(['generalRateBp']))).statusCode).toBe(404);
  });

  it('a signature is history, and the set’s reviewer moves only with a complete signed review — in the database too', async () => {
    const set = await itbis();
    await sign(set.id, signature(['generalRateBp']));
    await expect(t.db.execute(sql`update rule_reviews set scope = 'Otra cosa distinta que no dije nunca.' where rule_set_id = ${set.id}`)).rejects.toThrow();
    await expect(t.db.execute(sql`delete from rule_reviews where rule_set_id = ${set.id}`)).rejects.toThrow();
    await expect(t.db.execute(sql`update rule_sets set reviewer_name = 'Revisora de prueba', reviewed_on = '2026-11-14', review_due_on = '2027-05-14' where id = ${set.id}`)).rejects.toThrow();
    await expect(t.db.execute(sql`update rule_sets set review_due_on = '2030-01-01' where id = ${set.id}`)).rejects.toThrow();
  });
});

// ---- US-103 -------------------------------------------------------------------------------------

const HOUR = 3_600_000;
const PASSWORD = 'clave-segura-2026';
let keys = 0;

async function person(email: string): Promise<{ cookie: Record<string, string>; space: string }> {
  await request('POST', '/v1/auth/register', { email, password: PASSWORD });
  const job = [...t.mail.jobs].reverse().find((j) => j.kind === 'verify-email' && j.to === email);
  if (job?.kind !== 'verify-email') throw new Error('no verification email');
  await request('POST', '/v1/auth/verify', { token: new URL(job.verifyUrl).searchParams.get('token') });
  const res = await request('POST', '/v1/auth/session', { email, password: PASSWORD });
  const cookie = { cookie: `${SESSION_COOKIE}=${res.cookies.find((c) => c.name === SESSION_COOKIE)!.value}` };
  const space = (await request('GET', '/v1/spaces', undefined, cookie)).json().spaces[0].id as string;
  return { cookie, space };
}

type Figure = { id: string; standing: string; result: Record<string, string>; ruleSet: { id: string; version: number; signed: boolean }; correctedBy: { id: string; difference: Record<string, string>; defect: string } | null; corrects: { id: string; difference: Record<string, string> } | null };
const figure = async (p: { cookie: Record<string, string>; space: string }, body: Record<string, unknown>, key = `figure-${++keys}-key`) =>
  request('POST', `/v1/spaces/${p.space}/rule-figures`, body, { ...p.cookie, 'idempotency-key': key });
const figures = async (p: { cookie: Record<string, string>; space: string }) => (await request('GET', `/v1/spaces/${p.space}/rule-figures`, undefined, p.cookie)).json().figures as Figure[];
const itbisOn = (amountMinor: string, day = '2026-11-10') => ({ domain: 'itbis', day, inputs: { amountMinor } });
const DEFECT = 'La tasa general publicada no corresponde a la ley vigente.';
const step = (id: string, name: string, body?: unknown) => request('POST', `/v1/internal/rule-incidents/${id}/${name}`, body, internal);

async function correctedItbis(generalRateBp: number): Promise<string> {
  const id = (await request('POST', '/v1/internal/rule-sets', draftItbis({ values: { generalRateBp, reducedRateBp: 1600 } }), internal)).json().ruleSet.id;
  for (const k of ['generalRateBp', 'reducedRateBp']) await request('POST', `/v1/internal/rule-sets/${id}/sources`, source(k), internal);
  await request('POST', `/v1/internal/rule-sets/${id}/activate`, undefined, internal);
  return id;
}

describe('US-103 a wrong rule is corrected visibly', () => {
  it('the figures: ITBIS at its rate, TSS within its caps, ISR on the annualised scale — all from the rule set', async () => {
    const sets = await published();
    const v = (d: string) => sets.find((s) => s.domain === d && s.version === 1)!.values;
    expect(calculateRule('itbis', v('itbis'), { amountMinor: '10000000' })).toEqual({ taxMinor: '1800000' });
    expect(calculateRule('itbis', v('itbis'), { amountMinor: '10000000', rate: 'reduced' })).toEqual({ taxMinor: '1600000' });
    // RD$50,000 a month: both under their caps.
    expect(calculateRule('tss_contributions', v('tss_contributions'), { amountMinor: '5000000' })).toEqual({
      employeeTotalMinor: '295500', sfsEmployeeMinor: '152000', afpEmployeeMinor: '143500', sfsEmployerMinor: '354500', afpEmployerMinor: '355000',
    });
    // RD$300,000: SFS stops at 10 minimum wages (RD$232,230); AFP's cap of 20 is not reached.
    const high = calculateRule('tss_contributions', v('tss_contributions'), { amountMinor: '30000000' });
    expect(high.sfsEmployeeMinor).toBe('705979');
    expect(high.afpEmployeeMinor).toBe('861000');
    // RD$50,000 after TSS → RD$600,000 a year; 15 % over RD$416,220 = RD$27,567 a year, RD$2,297.25 a month.
    expect(calculateRule('isr_salaried', v('isr_salaried'), { amountMinor: '5000000' })).toEqual({ monthlyTaxMinor: '229725', annualTaxMinor: '2756700' });
    expect(calculateRule('isr_salaried', v('isr_salaried'), { amountMinor: '3000000' })).toEqual({ monthlyTaxMinor: '0', annualTaxMinor: '0' });
  });

  it('a figure is drawn from the set in force, posted once, and replays exactly', async () => {
    const ana = await person('ana@example.com');
    const res = await figure(ana, itbisOn('10000000'), 'figure-same-key');
    expect(res.statusCode).toBe(201);
    const f = res.json().figure as Figure;
    expect(f.result).toEqual({ taxMinor: '1800000' });
    expect(f.standing).toBe('current');
    expect(f.ruleSet).toMatchObject({ version: 1, signed: false });
    expect((await figure(ana, itbisOn('99'), 'figure-same-key')).json().figure.id).toBe(f.id);
    const replay = (await request('GET', `/v1/spaces/${ana.space}/rule-figures/${f.id}/replay`, undefined, ana.cookie)).json();
    expect(replay.matches).toBe(true);
    // Someone else's space is not theirs to read or write.
    const luis = await person('luis@example.com');
    expect((await request('GET', `/v1/spaces/${ana.space}/rule-figures`, undefined, luis.cookie)).statusCode).toBe(403);
    expect((await figure({ cookie: luis.cookie, space: ana.space }, itbisOn('100'))).statusCode).toBe(403);
    // A rate belongs to ITBIS alone; a day no set covers has no figure.
    expect((await figure(ana, { domain: 'tss_contributions', day: '2026-11-10', inputs: { amountMinor: '100', rate: 'general' } })).json().error.code).toBe('validation_failed');
    expect((await figure(ana, { domain: 'tss_contributions', day: '2026-01-15', inputs: { amountMinor: '100' } })).json().error.code).toBe('rule_set_missing');
    // FR-222: the posted figure is never changed, not even in the database.
    await expect(t.db.execute(sql`update rule_figures set result = '{"taxMinor":"1"}' where id = ${f.id}`)).rejects.toThrow();
    await expect(t.db.execute(sql`delete from rule_figures where id = ${f.id}`)).rejects.toThrow();
  });

  it('FR-222–FR-224, AC-21.2: contain, assess, notify, correct by recomputation, review — the old figure stays, the difference shows', async () => {
    const ana = await person('ana@example.com');
    const posted = (await figure(ana, itbisOn('10000000'))).json().figure as Figure;
    const itbis = posted.ruleSet.id;

    // Contain: no release, and at once.
    const opened = await request('POST', `/v1/internal/rule-sets/${itbis}/incidents`, { defect: DEFECT }, internal);
    expect(opened.statusCode).toBe(201);
    const incident = opened.json().incident;
    expect(incident).toMatchObject({ step: 'contained', containing: true, closed: false, late: [] });
    expect(incident.deadlines.assessBy).toBe(new Date(Date.parse(incident.openedAt) + 24 * HOUR).toISOString());
    expect((await figures(ana))[0]!.standing).toBe('contained');
    expect((await figure(ana, itbisOn('500'))).json().error.code).toBe('rule_set_contained');
    expect((await request('GET', `/v1/rule-sets/${itbis}`)).json().ruleSet).toMatchObject({ contained: true, incidents: [{ defect: DEFECT }] });
    expect((await request('POST', `/v1/internal/rule-sets/${itbis}/incidents`, { defect: DEFECT }, internal)).json().error.code).toBe('incident_open');

    // In order, each step once.
    expect((await step(incident.id, 'notify')).json().error).toMatchObject({ code: 'incident_out_of_order', details: { needs: 'assessed' } });
    t.clock.advance(3 * HOUR);
    const assessed = (await step(incident.id, 'assess', { assessment: 'Confirmado: la tasa debió ser 16 % en esta prueba.', confirmed: true })).json().incident;
    expect(assessed.assessed).toMatchObject({ confirmed: true, affectedFigures: 1, affectedSpaces: 1 });
    expect((await step(incident.id, 'assess', { assessment: 'Otra evaluación, distinta de la primera.', confirmed: false })).json().error.code).toBe('incident_step_done');
    expect((await step(incident.id, 'correct', { correctionSetId: itbis })).json().error.code).toBe('incident_out_of_order');

    t.clock.advance(10 * HOUR);
    const notified = (await step(incident.id, 'notify')).json().incident;
    expect(notified.notified.people).toBe(1);
    const notices = (await request('GET', '/v1/me/notifications', undefined, ana.cookie)).json().notifications as { kind: string; href: string; details: Record<string, string> }[];
    expect(notices.find((n) => n.kind === 'rule_defect')).toMatchObject({ href: '/cifras', details: { domain: 'itbis', count: '1' } });

    // The wrong set is still in force: put the corrected version in force first.
    expect((await step(incident.id, 'correct', { correctionSetId: itbis })).json().error.code).toBe('rule_set_still_in_force');
    const fixed = await correctedItbis(1600);
    t.clock.advance(20 * HOUR);
    const corrected = (await step(incident.id, 'correct', { correctionSetId: fixed })).json().incident;
    expect(corrected.corrected).toMatchObject({ correctionSetId: fixed, figures: 1 });
    expect(corrected.late).toEqual([]);

    const [fresh, old] = await figures(ana);
    expect(old!.id).toBe(posted.id);
    expect(old!.result).toEqual({ taxMinor: '1800000' });
    expect(old!.standing).toBe('corrected');
    expect(old!.correctedBy).toMatchObject({ id: fresh!.id, difference: { taxMinor: '-200000' }, defect: DEFECT });
    expect(fresh!.result).toEqual({ taxMinor: '1600000' });
    expect(fresh!.standing).toBe('current');
    expect(fresh!.corrects).toMatchObject({ id: posted.id, difference: { taxMinor: '-200000' } });
    const after = (await request('GET', '/v1/me/notifications', undefined, ana.cookie)).json().notifications as { kind: string }[];
    expect(after.filter((n) => n.kind === 'rule_corrected')).toHaveLength(1);
    // The old figure still replays exactly from the set it came from (AC-21.3).
    expect((await request('GET', `/v1/spaces/${ana.space}/rule-figures/${posted.id}/replay`, undefined, ana.cookie)).json().matches).toBe(true);

    // Record and review closes it.
    expect((await step(incident.id, 'review', { review: 'Faltó contrastar la tasa con la ley; ahora cada tasa cita el artículo.' })).json().incident).toMatchObject({ step: 'reviewed', closed: true });
    expect((await step(incident.id, 'review', { review: 'Una segunda revisión que no debería quedar.' })).json().error.code).toBe('incident_step_done');
    await expect(t.db.execute(sql`update rule_incidents set assessment = 'otra cosa' where id = ${incident.id}`)).rejects.toThrow();
    await expect(t.db.execute(sql`delete from rule_incidents where id = ${incident.id}`)).rejects.toThrow();
  });

  it('FR-224: a step past its deadline is marked late; an assessment that finds no defect lifts containment', async () => {
    const ana = await person('ana@example.com');
    const posted = (await figure(ana, itbisOn('10000000'))).json().figure as Figure;
    const incident = (await request('POST', `/v1/internal/rule-sets/${posted.ruleSet.id}/incidents`, { defect: DEFECT }, internal)).json().incident;
    t.clock.advance(25 * HOUR);
    const late = (await request('GET', '/v1/internal/rule-incidents', undefined, internal)).json().incidents[0];
    expect(late.late).toEqual(['assessed']);
    const assessed = (await step(incident.id, 'assess', { assessment: 'No hay defecto: la tasa coincide con la ley citada.', confirmed: false })).json().incident;
    expect(assessed).toMatchObject({ containing: false, late: ['assessed'], assessed: { affectedFigures: 0 } });
    // No defect: nothing to tell, nothing to correct — and the set calculates again.
    expect((await step(incident.id, 'notify')).json().error.code).toBe('incident_not_confirmed');
    expect((await figures(ana))[0]!.standing).toBe('current');
    expect((await figure(ana, itbisOn('500'))).statusCode).toBe(201);
    t.clock.advance(30 * HOUR);
    expect((await request('GET', '/v1/internal/rule-incidents', undefined, internal)).json().incidents[0].late).toEqual(['assessed']);
    expect((await step(incident.id, 'review', { review: 'Reporte revisado; la fuente oficial confirma la tasa.' })).json().incident.closed).toBe(true);
    // Not notified within 48 hours of a confirmed defect: late, until it is.
    const again = (await request('POST', `/v1/internal/rule-sets/${posted.ruleSet.id}/incidents`, { defect: DEFECT }, internal)).json().incident;
    await step(again.id, 'assess', { assessment: 'Confirmado en una segunda revisión de la fuente.', confirmed: true });
    t.clock.advance(49 * HOUR);
    expect((await request('GET', '/v1/internal/rule-incidents', undefined, internal)).json().incidents[0].late).toEqual(['notified']);
    expect((await request('GET', '/v1/internal/rule-incidents')).statusCode).toBe(401);
  });

  it('AC-21.1, AC-21.3: past the review date a figure is stale; a superseded set leaves its figures historical and replayable', async () => {
    const ana = await person('ana@example.com');
    const tss = (await figure(ana, { domain: 'tss_contributions', day: '2026-11-10', inputs: { amountMinor: '5000000' } })).json().figure as Figure;
    const itbis = (await figure(ana, itbisOn('10000000'))).json().figure as Figure;
    await correctedItbis(1800);
    const byId = async (id: string) => (await figures(ana)).find((f) => f.id === id)!;
    expect((await byId(itbis.id)).standing).toBe('historical');
    expect((await request('GET', `/v1/spaces/${ana.space}/rule-figures/${itbis.id}/replay`, undefined, ana.cookie)).json().matches).toBe(true);
    t.clock.advance(100 * DAY);
    // The session has long expired: sign in again.
    const res = await request('POST', '/v1/auth/session', { email: 'ana@example.com', password: PASSWORD });
    ana.cookie = { cookie: `${SESSION_COOKIE}=${res.cookies.find((c) => c.name === SESSION_COOKIE)!.value}` };
    expect((await byId(tss.id)).standing).toBe('stale');
    expect((await figure(ana, { domain: 'tss_contributions', day: '2027-02-20', inputs: { amountMinor: '5000000' } })).json().error.code).toBe('rule_set_review_due');
  });
});
