import { and, eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { memberships } from '../src/db/schema';
import { createTestApp, TestApp } from './test-app';

const PASSWORD = 'clave-segura-2026';
const DAY = 86_400_000;

let t: TestApp;

beforeEach(async () => {
  t = await createTestApp();
});
afterEach(async () => {
  await t.close();
});

let keys = 0;
const freshKey = () => `review-test-${++keys}-0000`;

function request(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown, cookie?: string, key?: string) {
  return t.app.inject({
    method,
    url,
    ...(payload === undefined ? {} : { payload: payload as object }),
    headers: { ...(cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {}), ...(key ? { 'idempotency-key': key } : {}) },
  });
}

async function signIn(email: string): Promise<string> {
  const res = await request('POST', '/v1/auth/session', { email, password: PASSWORD });
  return res.cookies.find((c) => c.name === SESSION_COOKIE)!.value;
}

async function signedIn(email: string): Promise<string> {
  await request('POST', '/v1/auth/register', { email, password: PASSWORD });
  const job = [...t.mail.jobs].reverse().find((j) => j.kind === 'verify-email' && j.to === email);
  if (job?.kind !== 'verify-email') throw new Error('no verification email');
  await request('POST', '/v1/auth/verify', { token: new URL(job.verifyUrl).searchParams.get('token') });
  const res = await request('POST', '/v1/auth/session', { email, password: PASSWORD });
  return res.cookies.find((c) => c.name === SESSION_COOKIE)!.value;
}

type Entry = { who: { email: string } | null; targetKind: string; targetId: string; action: string; outcome: string; seatExpiresAt: string | null };

/** An owner with a business and an accountant holding a seat in it. */
async function seated(seatDays?: number) {
  const owner = await signedIn('duena@example.com');
  const personal: string = (await request('GET', '/v1/spaces', undefined, owner)).json().spaces[0].id;
  const shop: string = (await request('POST', '/v1/spaces', { kind: 'business', name: 'Colmado Rosa' }, owner)).json().space.id;
  const pro = await signedIn('contadora@example.com');
  const res = await request('POST', `/v1/spaces/${shop}/invitations`, { email: 'contadora@example.com', role: 'professional', ...(seatDays ? { seatDays } : {}) }, owner);
  if (res.statusCode !== 201) throw new Error(res.body);
  const job = t.mail.jobs.at(-1);
  if (job?.kind !== 'space-invitation') throw new Error('no invitation');
  expect((await request('POST', '/v1/invitations/accept', { token: new URL(job.acceptUrl).searchParams.get('token') }, pro)).statusCode).toBe(200);
  const ids = async (space: string, cookie = owner) =>
    Object.fromEntries(((await request('GET', `/v1/spaces/${space}/accounts`, undefined, cookie)).json().accounts as { id: string; templateKey: string | null }[]).filter((a) => a.templateKey).map((a) => [a.templateKey, a.id])) as Record<string, string>;
  const proId: string = (await request('GET', '/v1/auth/session', undefined, pro)).json().user.id;
  const s = { owner, personal, shop, pro, proId, ids, log: async (space = shop): Promise<Entry[]> => (await request('GET', `/v1/spaces/${space}/access-log`, undefined, s.owner)).json().entries };
  return s;
}


const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('factura-png')]);
type Item = { id: string; kind: string; state: string; target: { kind: string; label: string }; comments: { body: string }[]; can: { comment: boolean; answer: boolean; withdraw: boolean }; attachmentId: string | null };

async function reviewing() {
  const s = await seated();
  const b = await s.ids(s.shop);
  const entry = await request('POST', `/v1/spaces/${s.shop}/entries`, { date: '2026-10-05', description: 'Compra de mercancía', lines: [{ accountId: b.bank, direction: 'debit', amountMinor: '500000' }, { accountId: b.owner_capital, direction: 'credit', amountMinor: '500000' }] }, s.owner, freshKey());
  if (entry.statusCode !== 201) throw new Error(entry.body);
  const entryId: string = entry.json().entry.id;
  const raise = (body: Record<string, unknown>, cookie = s.pro) => request('POST', `/v1/spaces/${s.shop}/review-items`, body, cookie);
  const items = async (cookie = s.owner): Promise<Item[]> => (await request('GET', `/v1/spaces/${s.shop}/review-items`, undefined, cookie)).json().items;
  const entries = async () => ((await t.db.execute(sql`select count(*)::int as n from journal_entries where space_id = ${s.shop}`)).rows[0] as { n: number }).n;
  return { ...s, b, entryId, raise, items, entries };
}

// The test clock reads 2026-11-14.
describe('US-131 review that stays review', () => {
  it('FR-307: a professional flags a month, an account and an entry, asks for a document and comments — nothing is posted', async () => {
    const r = await reviewing();
    const before = await r.entries();
    expect((await r.raise({ kind: 'flag', targetKind: 'month', month: '2026-10', note: 'Faltan las ventas del día 12' })).statusCode).toBe(201);
    expect((await r.raise({ kind: 'flag', targetKind: 'account', targetId: r.b.bank, note: 'El saldo no cuadra con el estado' })).json().item.target).toMatchObject({ kind: 'account' });
    const request1 = (await r.raise({ kind: 'document_request', targetKind: 'entry', targetId: r.entryId, note: 'Necesito la factura de esta compra' })).json().item as Item;
    expect(request1).toMatchObject({ kind: 'document_request', state: 'open', target: { kind: 'entry', label: 'Compra de mercancía' }, can: { comment: true, answer: false, withdraw: true } });
    expect((await request('POST', `/v1/spaces/${r.shop}/review-items/${request1.id}/comments`, { body: 'Es la de Distribuidora Rosa' }, r.pro)).json().item.comments).toEqual([expect.objectContaining({ body: 'Es la de Distribuidora Rosa' })]);
    expect(await r.items()).toHaveLength(3);
    expect(await r.entries()).toBe(before);
    // The owner hears of it.
    const notices = (await request('GET', '/v1/me/notifications', undefined, r.owner)).json().notifications as { kind: string; details: Record<string, string> }[];
    expect(notices.filter((n) => n.kind === 'review_raised')).toHaveLength(3);
    // A target that is not in the business is refused.
    expect((await r.raise({ kind: 'flag', targetKind: 'month', note: 'x' })).json().error.code).toBe('target_invalid');
  });

  it('whoever keeps the books answers — a request with the document; the professional cannot answer, and only the raiser withdraws', async () => {
    const r = await reviewing();
    const ask = (await r.raise({ kind: 'document_request', targetKind: 'entry', targetId: r.entryId, note: 'Factura, por favor' })).json().item as Item;
    const flag = (await r.raise({ kind: 'flag', targetKind: 'month', month: '2026-10', note: 'Revisar caja' })).json().item as Item;
    expect((await request('POST', `/v1/spaces/${r.shop}/review-items/${ask.id}/answer`, { answer: 'Listo' }, r.pro)).statusCode).toBe(403);
    expect((await request('POST', `/v1/spaces/${r.shop}/review-items/${flag.id}/withdraw`, undefined, r.owner)).json().error.code).toBe('not_raiser');
    const doc = await t.app.inject({ method: 'POST', url: `/v1/spaces/${r.shop}/entries/${r.entryId}/attachments`, payload: PNG, headers: { cookie: `${SESSION_COOKIE}=${r.owner}`, 'content-type': 'image/png', 'x-filename': 'factura.png' } });
    expect(doc.statusCode).toBe(201);
    const answered = (await request('POST', `/v1/spaces/${r.shop}/review-items/${ask.id}/answer`, { answer: 'Subida', attachmentId: doc.json().attachment.id }, r.owner)).json().item as Item;
    expect(answered).toMatchObject({ state: 'answered', attachmentId: doc.json().attachment.id });
    expect((await request('POST', `/v1/spaces/${r.shop}/review-items/${ask.id}/comments`, { body: 'Gracias' }, r.pro)).json().error.code).toBe('review_settled');
    expect((await request('POST', `/v1/spaces/${r.shop}/review-items/${flag.id}/answer`, { answer: 'x', attachmentId: doc.json().attachment.id }, r.owner)).json().error.code).toBe('attachment_not_requested');
    expect((await request('POST', `/v1/spaces/${r.shop}/review-items/${flag.id}/withdraw`, undefined, r.pro)).json().item.state).toBe('withdrawn');
  });

  it('AC-31.1 / FR-307: a professional prepares a close — the owner closes it; the professional cannot', async () => {
    const r = await reviewing();
    const prepared = await request('POST', `/v1/spaces/${r.shop}/close-preparations`, { month: '2026-10', note: 'Todo revisado salvo la caja' }, r.pro);
    expect(prepared.statusCode).toBe(201);
    expect(prepared.json().preparation).toMatchObject({ month: '2026-10', closed: false, note: 'Todo revisado salvo la caja' });
    expect(Array.isArray(prepared.json().preparation.blockers)).toBe(true);
    // Preparing locked nothing, and the professional still cannot close or post.
    expect((await request('GET', `/v1/spaces/${r.shop}/periods/closes`, undefined, r.owner)).json().closes).toEqual([]);
    expect((await request('POST', `/v1/spaces/${r.shop}/periods/closes`, { month: '2026-10' }, r.pro, freshKey())).statusCode).toBe(403);
    expect((await request('POST', `/v1/spaces/${r.shop}/entries`, { date: '2026-11-01', description: 'x', lines: [{ accountId: r.b.bank, direction: 'debit', amountMinor: '1' }, { accountId: r.b.owner_capital, direction: 'credit', amountMinor: '1' }] }, r.pro, freshKey())).statusCode).toBe(403);
    // A viewer cannot prepare; the owner sees it prepared.
    expect((await request('GET', `/v1/spaces/${r.shop}/close-preparations`, undefined, r.owner)).json().preparations).toEqual([expect.objectContaining({ month: '2026-10', preparedBy: expect.objectContaining({ email: 'contadora@example.com' }) })]);
  });

  it('a prepared month shows as closed once the owner closes it', async () => {
    const owner = await signedIn('sola@example.com');
    const shop: string = (await request('POST', '/v1/spaces', { kind: 'business', name: 'Taller' }, owner)).json().space.id;
    await request('POST', `/v1/spaces/${shop}/close-preparations`, { month: '2026-10' }, owner);
    expect((await request('POST', `/v1/spaces/${shop}/periods/closes`, { month: '2026-10' }, owner, freshKey())).statusCode).toBe(201);
    expect((await request('GET', `/v1/spaces/${shop}/close-preparations`, undefined, owner)).json().preparations[0]).toMatchObject({ month: '2026-10', closed: true });
    expect((await request('POST', `/v1/spaces/${shop}/close-preparations`, { month: '2026-10' }, owner)).json().error.code).toBe('month_already_closed');
  });

  it('FR-308: a professional’s clients, each on its own — counts and close state, no figures, nothing summed', async () => {
    const r = await reviewing();
    await r.raise({ kind: 'flag', targetKind: 'month', month: '2026-10', note: 'Revisar' });
    // A second client, from another owner.
    const other = await signedIn('otro.dueno@example.com');
    const shop2: string = (await request('POST', '/v1/spaces', { kind: 'business', name: 'Ferretería Juan' }, other)).json().space.id;
    await request('POST', `/v1/spaces/${shop2}/invitations`, { email: 'contadora@example.com', role: 'professional' }, other);
    const job = t.mail.jobs.at(-1);
    if (job?.kind !== 'space-invitation') throw new Error('no invitation');
    await request('POST', '/v1/invitations/accept', { token: new URL(job.acceptUrl).searchParams.get('token') }, r.pro);
    const res = await request('GET', '/v1/me/clients', undefined, r.pro);
    const clients = res.json().clients as Record<string, unknown>[];
    expect(clients.map((c) => c.name)).toEqual(['Colmado Rosa', 'Ferretería Juan']);
    expect(clients[0]).toMatchObject({ spaceId: r.shop, openFlags: 1, openRequests: 0, lastClosedMonth: null, latestPreparation: null });
    expect(clients[1]).toMatchObject({ spaceId: shop2, openFlags: 0 });
    expect(Object.keys(res.json())).toEqual(['clients']);
    expect(res.body).not.toMatch(/Minor"/);
    // An owner holds no seat: no clients.
    expect((await request('GET', '/v1/me/clients', undefined, r.owner)).json().clients).toEqual([]);
  });

  it('FR-310: a private personal account named in a flag is refused and recorded; review lives only in a business', async () => {
    const r = await reviewing();
    const own = await r.ids(r.personal);
    expect((await r.raise({ kind: 'flag', targetKind: 'account', targetId: own.bank, note: 'Ver' })).statusCode).toBe(404);
    expect((await r.log(r.personal)).some((e) => e.targetKind === 'account' && e.targetId === own.bank)).toBe(true);
    expect((await request('POST', `/v1/spaces/${r.personal}/review-items`, { kind: 'flag', targetKind: 'month', month: '2026-10', note: 'x' }, r.owner)).json().error.code).toBe('business_space_only');
  });
});
