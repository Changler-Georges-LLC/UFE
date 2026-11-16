import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GuidanceService } from '../src/guidance/guidance.service';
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

const request = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown, headers: Record<string, string> = {}) =>
  t.app.inject({ method, url, ...(payload === undefined ? {} : { payload: payload as object }), headers });

type G = { id: string; slug: string; version: number; status: string; category: string; stale: boolean };
const drafts = async () => (await request('GET', '/v1/internal/guidance', undefined, internal)).json().guidance as G[];
const review = { reviewerName: 'Lcda. María Gómez', reviewerRole: 'Contadora pública autorizada', verifiedOn: '2026-11-10', reviewDue: '2027-05-10' };

const article = (overrides: Record<string, unknown> = {}) => ({
  slug: 'prueba-sin-fuente',
  category: 'registration',
  audiences: ['individual'],
  title: 'Una guía de prueba',
  summary: 'Para probar que nada se publica sin su fuente.',
  institution: { name: 'DGII', url: 'https://dgii.gov.do' },
  documents: ['Cédula'],
  steps: ['Un paso'],
  limitations: 'Solo una prueba.',
  sources: [],
  ...overrides,
});

// The test clock reads 2026-11-14.
describe('US-081 plain-language guidance, sourced and reviewed', () => {
  it('FR-165: the five topics exist as drafts — and a draft reaches no one', async () => {
    const all = await drafts();
    expect(new Set(all.map((g) => g.category))).toEqual(new Set(['registration', 'invoicing', 'contributions', 'complaints', 'common_errors', 'credit']));
    expect(all.every((g) => g.status === 'draft')).toBe(true);
    expect((await request('GET', '/v1/guidance')).json().guidance).toEqual([]);
    expect((await request('GET', '/v1/guidance/inscripcion-rnc')).statusCode).toBe(404);
  });

  it('AC-15.1, FR-167: no source, or no named reviewer, and it is not published — not by the API, not by the database', async () => {
    const created = await request('POST', '/v1/internal/guidance', article(), internal);
    expect(created.statusCode).toBe(201);
    const id = created.json().guidance.id;
    const noSource = await request('POST', `/v1/internal/guidance/${id}/publish`, review, internal);
    expect(noSource.statusCode).toBe(422);
    expect(noSource.json().error.code).toBe('source_required');
    await expect(t.db.execute(sql`update guidance_articles set status = 'published', reviewer_name = 'X', verified_on = '2026-11-10', review_due = '2027-01-01' where id = ${id}`)).rejects.toThrow();

    const rnc = (await drafts()).find((g) => g.slug === 'inscripcion-rnc')!;
    const noReviewer = await request('POST', `/v1/internal/guidance/${rnc.id}/publish`, { ...review, reviewerName: '  ' }, internal);
    expect(noReviewer.json().error.code).toBe('reviewer_required');
    expect((await request('GET', '/v1/guidance')).json().guidance).toEqual([]);
  });

  it('FR-166: once a named reviewer publishes it, it carries its institution, documents, steps, audience, source, verification date and limits', async () => {
    const rnc = (await drafts()).find((g) => g.slug === 'inscripcion-rnc')!;
    expect((await request('POST', `/v1/internal/guidance/${rnc.id}/publish`, review, internal)).statusCode).toBe(200);
    const g = (await request('GET', '/v1/guidance/inscripcion-rnc')).json().guidance;
    expect(g).toMatchObject({
      slug: 'inscripcion-rnc',
      category: 'registration',
      status: 'published',
      institution: { name: 'Dirección General de Impuestos Internos (DGII)', url: 'https://dgii.gov.do' },
      sources: [{ title: 'DGII — Portal oficial', url: 'https://dgii.gov.do' }],
      reviewer: { name: 'Lcda. María Gómez', role: 'Contadora pública autorizada' },
      verifiedOn: '2026-11-10',
      reviewDue: '2027-05-10',
      stale: false,
    });
    expect(g.documents.length).toBeGreaterThan(0);
    expect(g.steps.length).toBeGreaterThan(0);
    expect(g.limitations).toMatch(/no asesoría/);
    expect(g.audiences).toContain('formal_business');
    // By audience: a household is not this guide's reader.
    expect((await request('GET', '/v1/guidance?audience=household')).json().guidance).toEqual([]);
    expect((await request('GET', '/v1/guidance?audience=individual')).json().guidance).toHaveLength(1);
  });

  it('a published version is never edited: a correction is a new version, and the old one is withdrawn', async () => {
    const rnc = (await drafts()).find((g) => g.slug === 'inscripcion-rnc')!;
    await request('POST', `/v1/internal/guidance/${rnc.id}/publish`, review, internal);
    expect((await request('PUT', `/v1/internal/guidance/${rnc.id}`, article({ slug: 'inscripcion-rnc', sources: [{ title: 'DGII', url: 'https://dgii.gov.do' }] }), internal)).json().error.code).toBe('guidance_not_draft');
    await expect(t.db.execute(sql`update guidance_articles set title = 'Otro' where id = ${rnc.id}`)).rejects.toThrow();
    await expect(t.db.execute(sql`delete from guidance_articles where id = ${rnc.id}`)).rejects.toThrow();

    const v2 = (await request('POST', '/v1/internal/guidance', article({ slug: 'inscripcion-rnc', title: 'Inscribirte en el RNC (corregido)', sources: [{ title: 'DGII', url: 'https://dgii.gov.do' }] }), internal)).json().guidance;
    expect(v2.version).toBe(2);
    await request('POST', `/v1/internal/guidance/${v2.id}/publish`, review, internal);
    expect((await request('GET', '/v1/guidance/inscripcion-rnc')).json().guidance).toMatchObject({ version: 2, title: 'Inscribirte en el RNC (corregido)' });
    expect((await drafts()).find((g) => g.id === rnc.id)!.status).toBe('withdrawn');
    // Withdrawn entirely: it reaches no one.
    await request('POST', `/v1/internal/guidance/${v2.id}/withdraw`, undefined, internal);
    expect((await request('GET', '/v1/guidance/inscripcion-rnc')).statusCode).toBe(404);
  });

  it('AC-15.2: past its review date it is stale — still readable, marked as such, and no calculation may rest on it', async () => {
    const tss = (await drafts()).find((g) => g.slug === 'aportes-seguridad-social')!;
    await request('POST', `/v1/internal/guidance/${tss.id}/publish`, { ...review, reviewDue: '2026-12-01' }, internal);
    const service = t.app.get(GuidanceService);
    await expect(service.requireCurrent('aportes-seguridad-social')).resolves.toMatchObject({ stale: false });
    t.clock.advance(18 * DAY); // 2 December
    expect((await request('GET', '/v1/guidance/aportes-seguridad-social')).json().guidance.stale).toBe(true);
    await expect(service.requireCurrent('aportes-seguridad-social')).rejects.toMatchObject({ response: { error: { code: 'guidance_stale' } } });
  });

  it('editing and publishing are for the editors only', async () => {
    expect((await request('GET', '/v1/internal/guidance')).statusCode).toBe(401);
    expect((await request('POST', '/v1/internal/guidance', article())).statusCode).toBe(401);
  });
});
