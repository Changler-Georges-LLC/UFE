import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RulesService } from '../src/rules/rules.service';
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
    expect(sets.map((s) => `${s.domain} v${s.version}`).sort()).toEqual(['christmas_salary v1', 'christmas_salary v2', 'isr_salaried v1', 'isr_salaried v2', 'itbis v1', 'tss_contributions v1']);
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
