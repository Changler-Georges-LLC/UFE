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
const freshKey = () => `draft-test-${++keys}-0000`;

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
  const draft = async (period: string, key = freshKey()) => request('POST', `/v1/spaces/${space}/declaration-drafts`, { obligation: 'it1', period }, cookie, key);
  const get = (path: string) => request('GET', `/v1/spaces/${space}/declaration-drafts${path}`, undefined, cookie);
  return { cookie, space, ids, profile, sell, bill, draft, get };
}

// The test clock reads 2026-11-14.
describe('US-091 a declaration draft with its supporting evidence', () => {
  it('FR-189, FR-190, AC-18.1: the draft says it is not a filing and lists the rule versions — opened and exported', async () => {
    const b = await business();
    await b.profile();
    await b.sell('2026-10-05', [{ description: 'Cemento', quantity: '10', unitPriceMinor: '100000', itbis: 'general' }]);
    const res = await b.draft('2026-10', 'draft-once-0001');
    expect(res.statusCode).toBe(201);
    const d = res.json().draft;
    expect(d).toMatchObject({ kind: 'draft', notAFiling: true, obligation: 'it1', period: '2026-10', estimate: { result: { chargedMinor: '180000' } } });
    expect(d.ruleSets).toEqual([
      { domain: 'itbis', id: expect.any(String), version: 1, title: 'Tasas de ITBIS', signed: false },
      { domain: 'tax_deadlines', id: expect.any(String), version: 1, title: 'Fechas límite de la DGII', signed: false },
    ]);
    // The same request is the same draft; opening it is the same too.
    expect((await b.draft('2026-10', 'draft-once-0001')).json().draft.id).toBe(d.id);
    expect((await b.get(`/${d.id}`)).json().draft).toMatchObject({ id: d.id, notAFiling: true });
    expect((await b.get('')).json().drafts.map((x: { id: string }) => x.id)).toEqual([d.id]);

    const json = await b.get(`/${d.id}/export.json`);
    expect(json.headers['content-disposition']).toContain('attachment');
    expect(json.json()).toMatchObject({ format: 'ufe-declaration-draft', kind: 'draft', notAFiling: true, submitted: false, advice: false, draft: { id: d.id, ruleSets: [{ version: 1 }, { version: 1 }] } });

    const pdf = await b.get(`/${d.id}/export.pdf`);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    const text = pdf.rawPayload.toString('latin1');
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    expect(text).toContain('BORRADOR');
    expect(text).toContain('Tasas de ITBIS \\227 v1');
    expect(text).toContain('Fechas l\\355mite de la DGII \\227 v1');
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
    const en = (await b.get(`/${d.id}/export.pdf?lang=en`)).rawPayload.toString('latin1');
    expect(en).toContain('DRAFT');
    // Kept as made.
    await expect(t.db.execute(sql`update declaration_drafts set period = '2026-09' where id = ${d.id}`)).rejects.toThrow();
  });

  it('FR-191, AC-18.2: two missing documents are both named; an attached one is listed with its file', async () => {
    const b = await business();
    await b.profile();
    await b.bill('2026-10-02', '100000', 'B0100000011');
    await b.bill('2026-10-06', '200000', 'B0100000012');
    const third = await b.bill('2026-10-09', '300000', 'B0100000013');
    // The third bill's supplier invoice is attached to its entry.
    const { entry_id } = ((await t.db.execute(sql`select entry_id from supplier_bills where id = ${third.id}`)).rows as { entry_id: string }[])[0]!;
    const { id: userId } = ((await t.db.execute(sql`select id from users where email = 'dona@example.com'`)).rows as { id: string }[])[0]!;
    await t.db.transaction(async (tx) => {
      const doc = ((await tx.execute(sql`insert into documents (space_id, sha256, content_type, size_bytes, filename, content, actor_user_id) values (${b.space}, encode(sha256(decode('25504446', 'hex')), 'hex'), 'application/pdf', 4, 'factura-corripio-13.pdf', decode('25504446', 'hex'), ${userId}) returning id`)).rows as { id: string }[])[0]!;
      const att = ((await tx.execute(sql`insert into attachments (space_id, target_kind, entry_id, actor_user_id) values (${b.space}, 'entry', ${entry_id}, ${userId}) returning id`)).rows as { id: string }[])[0]!;
      await tx.execute(sql`insert into attachment_versions (attachment_id, version, document_id, actor_user_id) values (${att.id}, 1, ${doc.id}, ${userId})`);
    });
    const d = (await b.draft('2026-10')).json().draft;
    expect(d.evidence.missing).toEqual([
      expect.objectContaining({ supplier: 'Distribuidora Corripio', reference: 'B0100000011', date: '2026-10-02', itbisMinor: '18000', files: [] }),
      expect.objectContaining({ supplier: 'Distribuidora Corripio', reference: 'B0100000012', date: '2026-10-06', itbisMinor: '36000', files: [] }),
    ]);
    expect(d.evidence.attached).toEqual([expect.objectContaining({ reference: 'B0100000013', files: ['factura-corripio-13.pdf'] })]);
    const pdf = (await b.get(`/${d.id}/export.pdf`)).rawPayload.toString('latin1');
    expect(pdf).toContain('B0100000011');
    expect(pdf).toContain('B0100000012');
    expect(pdf).toContain('factura-corripio-13.pdf');
  });

  it('AC-18.4: there is no route that submits a declaration — the attempt is refused at routing', async () => {
    const b = await business();
    await b.profile();
    const d = (await b.draft('2026-10')).json().draft;
    for (const path of [`/${d.id}/submit`, `/${d.id}/file`, `/${d.id}/send`]) {
      const res = await request('POST', `/v1/spaces/${b.space}/declaration-drafts${path}`, {}, b.cookie, freshKey());
      expect(res.statusCode).toBe(404);
    }
    expect((await request('POST', `/v1/spaces/${b.space}/declarations`, { obligation: 'it1', period: '2026-10' }, b.cookie, freshKey())).statusCode).toBe(404);
  });

  it('is refused as any calculation is, and is a business’s own', async () => {
    const b = await business();
    expect((await b.draft('2026-10')).json().error.code).toBe('tax_profile_unconfirmed');
    await b.profile();
    const d = (await b.draft('2026-10')).json().draft;
    const other = await signedIn('luis@example.com');
    expect((await request('GET', `/v1/spaces/${b.space}/declaration-drafts/${d.id}`, undefined, other)).statusCode).toBe(403);
    expect((await request('GET', `/v1/spaces/${b.space}/declaration-drafts/${d.id}/export.pdf`, undefined, other)).statusCode).toBe(403);
    expect((await b.get('/00000000-0000-4000-8000-000000000000')).statusCode).toBe(404);
  });
});
