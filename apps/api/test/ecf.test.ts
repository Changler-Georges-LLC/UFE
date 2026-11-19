import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { createTestApp, TestApp } from './test-app';
import { EcfPartner } from '../src/ecf/partner';

const PASSWORD = 'clave-segura-2026';
const TOKEN = 'token-interno-de-prueba-0123456789abcdef';
const internal = { 'x-internal-token': TOKEN };
let t: TestApp;

beforeEach(async () => {
  t = await createTestApp({ INTERNAL_TOKEN: TOKEN });
});
afterEach(async () => {
  await t.close();
});

let keys = 0;
const freshKey = () => `ecf-test-${++keys}-0000`;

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
  const profile = async () => {
    const d = (await request('POST', `/v1/spaces/${space}/tax-determinations`, { legal_form: 'company', regime: 'ordinary', itbis: 'yes' }, cookie, freshKey())).json().determination;
    await request('POST', `/v1/spaces/${space}/tax-profile`, { determinationId: d.id, taxId: '131234569', effectiveFrom: '2026-01-01' }, cookie);
  };
  const post = async (path: string, body: unknown) => {
    const res = await request('POST', `/v1/spaces/${space}${path}`, body, cookie, freshKey());
    if (res.statusCode >= 300) throw new Error(res.body);
    return res.json();
  };
  const get = (path: string) => request('GET', `/v1/spaces/${space}${path}`, undefined, cookie);
  return { cookie, space, ids, profile, post, get };
}


const line = { description: 'Cemento gris', quantity: '2', unitPriceMinor: '50000', itbis: 'general' };

async function withSales() {
  const b = await business();
  await b.profile();
  const juan = (await b.post('/customers', { name: 'Ferretería Juan', taxId: '131234569' })).customer;
  const credit = (await b.post('/sales', { kind: 'credit', customerId: juan.id, reference: 'E310000000001', soldOn: '2026-11-10', lines: [line] })).sale;
  const issue = (saleId: string, key = freshKey()) => request('POST', `/v1/spaces/${b.space}/ecf-documents`, { saleId }, b.cookie, key);
  const list = async () => (await b.get('/ecf-documents')).json();
  return { ...b, juan, credit, issue, list };
}

// The test clock reads 2026-11-14.
describe('US-093 an e-CF issued from the sale that recorded the revenue', () => {
  it('FR-197, FR-198, FR-200: draft, signed, submitted, accepted — each move attributed and timed, the submission keyed by document and attempt', async () => {
    const b = await withSales();
    expect((await b.list()).issuable).toMatchObject([{ saleId: b.credit.id, reference: 'E310000000001', blocker: null }]);
    const res = await b.issue(b.credit.id, 'ecf-once-0001');
    expect(res.statusCode).toBe(201);
    const doc = res.json().document;
    expect(doc).toMatchObject({ saleId: b.credit.id, generation: 1, encf: 'E310000000001', ecfType: '31', state: 'accepted', buyerTaxId: '131234569', totalMinor: b.credit.totalMinor, itbisMinor: b.credit.itbisMinor, issuedOn: '2026-11-10', simulated: true });
    expect(doc.transitions.map((x: { from: string | null; to: string; actor: string }) => [x.from, x.to, x.actor])).toEqual([
      [null, 'draft', 'user'],
      ['draft', 'signed', 'user'],
      ['signed', 'submitted', 'user'],
      ['submitted', 'accepted', 'partner'],
    ]);
    expect(doc.transitions[2]).toMatchObject({ attempt: 1 });
    expect(doc.transitions[3].partnerReference).toMatch(/^PRUEBA-[0-9A-F]{12}$/);
    const [submitted] = (await t.db.execute(sql`select submission_key from ecf_transitions where document_id = ${doc.id} and to_state = 'submitted'`)).rows as { submission_key: string }[];
    expect(submitted!.submission_key).toBe(`${doc.id}:1`);

    // AC-19.3: the same request twice is one document and the first answer.
    const again = await b.issue(b.credit.id, 'ecf-once-0001');
    expect(again.json().document).toEqual(doc);
    // A second issue of the same sale is refused: it has its e-CF.
    const twice = await b.issue(b.credit.id);
    expect(twice.statusCode).toBe(409);
    expect(twice.json().error.code).toBe('ecf_already_issued');
    const listed = await b.list();
    expect(listed.issuable).toEqual([]);
    expect(listed.documents.map((d: { id: string }) => d.id)).toEqual([doc.id]);
    expect(listed.simulated).toBe(true);
    expect((await b.list()).documents.find((d: { id: string }) => d.id === doc.id)).toEqual(doc);
  });

  it('refuses what cannot be an e-CF: no e-NCF, a credit e-CF without the buyer’s RNC, no confirmed profile', async () => {
    const b = await withSales();
    const printed = (await b.post('/sales', { kind: 'credit', customerId: b.juan.id, reference: 'B0100000001', soldOn: '2026-11-10', lines: [line] })).sale;
    const r1 = await b.issue(printed.id);
    expect(r1.statusCode).toBe(422);
    expect(r1.json().error.code).toBe('ecf_needs_encf');

    const walkIn = (await b.post('/customers', { name: 'Cliente de mostrador' })).customer;
    const noRnc = (await b.post('/sales', { kind: 'credit', customerId: walkIn.id, reference: 'E310000000002', soldOn: '2026-11-11', lines: [line] })).sale;
    expect((await b.list()).issuable).toContainEqual(expect.objectContaining({ saleId: noRnc.id, blocker: 'buyer_tax_id_required' }));
    const r2 = await b.issue(noRnc.id);
    expect(r2.statusCode).toBe(422);
    expect(r2.json().error.code).toBe('buyer_tax_id_required');

    // A consumer e-CF needs no buyer.
    const consumer = (await b.post('/sales', { kind: 'cash', moneyAccountId: b.ids.cash_register, reference: 'E320000000001', soldOn: '2026-11-12', lines: [line] })).sale;
    const r3 = await b.issue(consumer.id);
    expect(r3.statusCode).toBe(201);
    expect(r3.json().document).toMatchObject({ ecfType: '32', buyerTaxId: null, state: 'accepted' });
    expect((await t.db.execute(sql`select count(*)::int as n from ecf_documents where sale_id in (${printed.id}, ${noRnc.id})`)).rows).toEqual([{ n: 0 }]);
  });

  it('needs the tax profile in force on the sale’s day: the issuer is the taxpayer it names', async () => {
    const b = await business();
    const sale = (await b.post('/sales', { kind: 'cash', moneyAccountId: b.ids.cash_register, reference: 'E320000000001', soldOn: '2026-11-12', lines: [{ description: 'Pan', quantity: '1', unitPriceMinor: '5000' }] })).sale;
    const res = await request('POST', `/v1/spaces/${b.space}/ecf-documents`, { saleId: sale.id }, b.cookie, freshKey());
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toMatch(/^tax_/);
    expect((await t.db.execute(sql`select count(*)::int as n from ecf_documents`)).rows).toEqual([{ n: 0 }]);
  });

  it('FR-208: a rejection keeps the code and the message, and the sale is issued again as a new draft — never the rejected one', async () => {
    const b = await withSales();
    const partner = t.app.get(EcfPartner);
    const real = partner.submit.bind(partner);
    partner.submit = async () => ({ outcome: 'rejected', reference: 'TRK-1', code: '2', message: 'RNC del comprador no válido' });
    const first = (await b.issue(b.credit.id)).json().document;
    expect(first).toMatchObject({ state: 'rejected', generation: 1 });
    expect(first.transitions.at(-1)).toMatchObject({ from: 'submitted', to: 'rejected', actor: 'partner', partnerReference: 'TRK-1', code: '2', message: 'RNC del comprador no válido' });
    expect((await b.list()).issuable).toMatchObject([{ saleId: b.credit.id }]);
    partner.submit = real;
    const second = (await b.issue(b.credit.id)).json().document;
    expect(second).toMatchObject({ state: 'accepted', generation: 2 });
    expect(second.id).not.toBe(first.id);
    expect((await b.list()).documents.find((d: { id: string }) => d.id === first.id).state).toBe('rejected');
  });

  it('AC-19.1, INV-22: the database refuses a move the machine does not allow, and an issued document is never changed', async () => {
    const b = await withSales();
    const doc = (await b.issue(b.credit.id)).json().document;
    await expect(t.db.execute(sql`insert into ecf_transitions (space_id, document_id, seq, from_state, to_state, actor_kind, created_at) values (${b.space}, ${doc.id}, 5, 'accepted', 'signed', 'partner', now())`)).rejects.toThrow();
    await expect(t.db.execute(sql`insert into ecf_transitions (space_id, document_id, seq, from_state, to_state, actor_kind, created_at) values (${b.space}, ${doc.id}, 4, 'submitted', 'rejected', 'partner', now())`)).rejects.toThrow();
    await expect(t.db.execute(sql`update ecf_documents set encf = 'E310000000009' where id = ${doc.id}`)).rejects.toThrow();
    await expect(t.db.execute(sql`delete from ecf_transitions where document_id = ${doc.id}`)).rejects.toThrow();
    expect((await b.list()).documents.find((d: { id: string }) => d.id === doc.id)).toEqual(doc);
  });
});

describe('US-094 the state an invoice is in, as the partner last said it', () => {
  it('a submission waiting for its answer stays submitted until the partner answers; asking again moves it, attributed to the partner', async () => {
    const b = await withSales();
    const partner = t.app.get(EcfPartner);
    partner.submit = async () => ({ outcome: 'pending', reference: 'TRK-9' });
    const doc = (await b.issue(b.credit.id)).json().document;
    expect(doc).toMatchObject({ state: 'submitted', rejection: null, escalated: false });
    expect(doc.transitions).toHaveLength(3);
    const ask = () => request('POST', `/v1/spaces/${b.space}/ecf-documents/${doc.id}/status`, undefined, b.cookie);

    let asked: string | null = null;
    partner.status = async (key) => ((asked = key), { outcome: 'pending', reference: 'TRK-9' });
    const r1 = await ask();
    expect(r1.statusCode).toBe(200);
    expect(r1.json()).toMatchObject({ answer: 'pending', document: { state: 'submitted' } });
    expect(asked).toBe(`${doc.id}:1`);
    expect(r1.json().document.transitions).toHaveLength(3);

    partner.status = async () => ({ outcome: 'unreachable' });
    const r2 = await ask();
    expect(r2.json()).toMatchObject({ answer: 'unreachable', document: { state: 'submitted' } });

    partner.status = async () => ({ outcome: 'accepted', reference: 'TRK-9' });
    const r3 = await ask();
    expect(r3.json()).toMatchObject({ answer: 'accepted', document: { state: 'accepted' } });
    expect(r3.json().document.transitions.at(-1)).toMatchObject({ from: 'submitted', to: 'accepted', actor: 'partner', partnerReference: 'TRK-9' });

    // Accepted is the end: there is nothing to ask, and nothing is recorded.
    const r4 = await ask();
    expect(r4.statusCode).toBe(409);
    expect(r4.json().error.code).toBe('ecf_not_waiting');
    const one = await b.get(`/ecf-documents/${doc.id}`);
    expect(one.json().document).toEqual(r3.json().document);
  });

  it('FR-203, AC-19.6: a rejection code UFE cannot explain is flagged for review and shown in the partner’s words — no meaning is made up', async () => {
    const b = await withSales();
    t.app.get(EcfPartner).submit = async () => ({ outcome: 'rejected', reference: 'TRK-3', code: '917', message: 'Secuencia utilizada' });
    const doc = (await b.issue(b.credit.id)).json().document;
    expect(doc).toMatchObject({ state: 'rejected', escalated: true, rejection: { code: '917', message: 'Secuencia utilizada', known: false } });
    expect((await b.list()).documents[0].escalated).toBe(true);
  });

  it('a document of another space is not found', async () => {
    const b = await withSales();
    const doc = (await b.issue(b.credit.id)).json().document;
    const other = await signedIn('otro@example.com');
    const space: string = (await request('POST', '/v1/spaces', { kind: 'business', name: 'Otro negocio' }, other)).json().space.id;
    const res = await request('GET', `/v1/spaces/${space}/ecf-documents/${doc.id}`, undefined, other);
    expect(res.statusCode).toBe(404);
  });
});

/** A contingency rule set put in force for the test — UFE publishes none until it is read from its source. */
async function contingencyRule(values: { permitted: boolean; types: string[] }): Promise<string> {
  const draft = await t.app.inject({
    method: 'POST',
    url: '/v1/internal/rule-sets',
    headers: internal,
    payload: { domain: 'ecf_contingency', title: 'Contingencia de prueba', effectiveFrom: '2026-01-01', effectiveTo: null, values, limitations: 'Prueba.', reviewDueOn: '2027-05-01' },
  });
  if (draft.statusCode !== 201) throw new Error(draft.body);
  const id = draft.json().ruleSet.id as string;
  for (const k of Object.keys(values)) {
    await t.app.inject({ method: 'POST', url: `/v1/internal/rule-sets/${id}/sources`, headers: internal, payload: { factKey: k, fact: `Fuente de ${k}.`, authority: 'DGII', documentRef: 'Norma de prueba', url: null, retrievedOn: '2026-11-14', confidence: 'official' } });
  }
  const res = await t.app.inject({ method: 'POST', url: `/v1/internal/rule-sets/${id}/activate`, headers: internal });
  if (res.statusCode >= 300) throw new Error(res.body);
  return id;
}

describe('US-095 the rules applied when the authority cannot be reached', () => {
  it('AC-19.5: no rule allows contingency — issuance refused with the reason, the draft kept, carried on once the authority is back', async () => {
    const b = await withSales();
    const partner = t.app.get(EcfPartner);
    partner.reachable = async () => false;
    const res = await b.issue(b.credit.id, 'ecf-outage-0001');
    expect(res.statusCode).toBe(503);
    expect(res.json().error).toMatchObject({ code: 'ecf_partner_unreachable', details: { contingency: 'no_rule_set' } });
    const id = res.json().error.details.documentId as string;
    const listed = await b.list();
    expect(listed.documents).toMatchObject([{ id, state: 'draft', contingency: null }]);
    expect(listed.documents[0].transitions).toHaveLength(1);
    expect(listed.issuable).toEqual([]);

    partner.reachable = async () => true;
    const go = await request('POST', `/v1/spaces/${b.space}/ecf-documents/${id}/continue`, undefined, b.cookie);
    expect(go.statusCode).toBe(200);
    expect(go.json().document).toMatchObject({ id, state: 'accepted' });
    const again = await request('POST', `/v1/spaces/${b.space}/ecf-documents/${id}/continue`, undefined, b.cookie);
    expect(again.statusCode).toBe(409);
    expect(again.json().error.code).toBe('ecf_not_draft');
  });

  it('refuses contingency the rule set does not allow: not permitted at all, or not for this type', async () => {
    const b = await withSales();
    t.app.get(EcfPartner).reachable = async () => false;
    await contingencyRule({ permitted: true, types: ['32'] });
    const r1 = await b.issue(b.credit.id);
    expect(r1.json().error.details.contingency).toBe('type_not_permitted');
    await contingencyRule({ permitted: false, types: ['31'] });
    const r2 = await b.issue(b.credit.id, 'ecf-again-0002');
    // The same sale has its draft; a new request for it is refused as already issued — the draft is carried on instead.
    expect(r2.statusCode).toBe(409);
    const id = r1.json().error.details.documentId as string;
    const r3 = await request('POST', `/v1/spaces/${b.space}/ecf-documents/${id}/continue`, undefined, b.cookie);
    expect(r3.statusCode).toBe(503);
    expect(r3.json().error.details.contingency).toBe('not_permitted');
  });

  it('AC-19.4, FR-202: contingency allowed — issued, labelled contingent with the rule set that allowed it, queued and sent again under the same key', async () => {
    const b = await withSales();
    const partner = t.app.get(EcfPartner);
    const ruleSetId = await contingencyRule({ permitted: true, types: ['31', '32'] });
    partner.reachable = async () => false;
    const keys: string[] = [];
    const submit = partner.submit.bind(partner);
    partner.submit = async (key, doc) => (keys.push(key), submit(key, doc));
    const res = await b.issue(b.credit.id);
    expect(res.statusCode).toBe(201);
    const doc = res.json().document;
    expect(doc).toMatchObject({ state: 'contingent', contingency: { ruleSetId } });
    expect(doc.transitions.map((x: { to: string }) => x.to)).toEqual(['draft', 'signed', 'submitted', 'contingent']);
    expect(keys).toEqual([]);

    const resend = () => t.app.inject({ method: 'POST', url: '/v1/internal/ecf/resend', headers: internal });
    expect((await resend()).json()).toEqual({ resent: 1, answered: 0, waiting: 1 });
    expect((await t.app.inject({ method: 'POST', url: '/v1/internal/ecf/resend' })).statusCode).toBe(401);

    partner.reachable = async () => true;
    expect((await resend()).json()).toEqual({ resent: 1, answered: 1, waiting: 0 });
    expect(keys).toEqual([`${doc.id}:1`]);
    const after = (await b.list()).documents[0];
    expect(after).toMatchObject({ state: 'accepted', contingency: { ruleSetId } });
    expect(after.transitions.at(-1)).toMatchObject({ from: 'contingent', to: 'accepted', actor: 'partner' });
    expect((await resend()).json()).toEqual({ resent: 0, answered: 0, waiting: 0 });
  });

  it('a contingent document can be sent again from its page', async () => {
    const b = await withSales();
    const partner = t.app.get(EcfPartner);
    await contingencyRule({ permitted: true, types: ['31'] });
    partner.reachable = async () => false;
    const doc = (await b.issue(b.credit.id)).json().document;
    const ask = () => request('POST', `/v1/spaces/${b.space}/ecf-documents/${doc.id}/status`, undefined, b.cookie);
    expect((await ask()).json()).toMatchObject({ answer: 'unreachable', document: { state: 'contingent' } });
    partner.reachable = async () => true;
    expect((await ask()).json()).toMatchObject({ answer: 'accepted', document: { state: 'accepted' } });
  });

  it('FR-204: an expired certificate stops signing and keeps the draft; renewal is surfaced, and the draft carries on once renewed', async () => {
    const b = await withSales();
    const partner = t.app.get(EcfPartner);
    let signed = 0;
    const sign = partner.sign.bind(partner);
    partner.sign = async (doc) => (signed++, sign(doc));
    partner.certificate = async () => ({ expiresOn: '2026-11-01' });
    expect((await b.list()).certificate).toEqual({ expiresOn: '2026-11-01', expired: true, expiresSoon: false });
    const res = await b.issue(b.credit.id);
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatchObject({ code: 'ecf_certificate_expired', details: { expiredOn: '2026-11-01' } });
    expect(signed).toBe(0);
    const id = res.json().error.details.documentId as string;
    expect((await b.list()).documents[0]).toMatchObject({ id, state: 'draft' });

    partner.certificate = async () => ({ expiresOn: '2026-12-01' });
    expect((await b.list()).certificate).toEqual({ expiresOn: '2026-12-01', expired: false, expiresSoon: true });
    const go = await request('POST', `/v1/spaces/${b.space}/ecf-documents/${id}/continue`, undefined, b.cookie);
    expect(go.json().document.state).toBe('accepted');
    expect(signed).toBe(1);
  });

  it('the database refuses a contingent move with no rule set behind it', async () => {
    const b = await withSales();
    t.app.get(EcfPartner).submit = async () => ({ outcome: 'pending', reference: 'TRK-1' });
    const doc = (await b.issue(b.credit.id)).json().document;
    await expect(t.db.execute(sql`insert into ecf_transitions (space_id, document_id, seq, from_state, to_state, actor_kind, created_at) values (${b.space}, ${doc.id}, 4, 'submitted', 'contingent', 'partner', now())`)).rejects.toThrow();
  });
});
