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
const freshKey = () => `documents-test-${++keys}-0000`;

function request(method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, payload?: unknown, cookie?: string, key?: string) {
  return t.app.inject({
    method,
    url,
    ...(payload === undefined ? {} : { payload: payload as object }),
    headers: {
      ...(cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {}),
      ...(key ? { 'idempotency-key': key } : {}),
    },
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

type Acc = { id: string; templateKey: string | null; balanceMinor: string };

type Row = { id: string; templateKey: string | null; group: string; openingMinor: string; movementMinor: string; closingMinor: string };

async function space(kind: 'business' | 'personal', email = 'dona@example.com') {
  const cookie = await signedIn(email);
  const id: string =
    kind === 'business'
      ? (await request('POST', '/v1/spaces', { kind: 'business', name: 'Colmado Doña Rosa' }, cookie)).json().space.id
      : (await request('GET', '/v1/spaces', undefined, cookie)).json().spaces[0].id;
  const list = async (): Promise<Acc[]> => (await request('GET', `/v1/spaces/${id}/accounts`, undefined, cookie)).json().accounts;
  const ids = Object.fromEntries((await list()).filter((a) => a.templateKey).map((a) => [a.templateKey, a.id])) as Record<string, string>;
  const post = async (path: string, body: Record<string, unknown>) => {
    const res = await request('POST', `/v1/spaces/${id}/${path}`, body, cookie, freshKey());
    if (res.statusCode >= 300) throw new Error(`${path}: ${res.body}`);
    return res.json();
  };
  const rollover = async (month: string) => (await request('GET', `/v1/spaces/${id}/periods/rollover?month=${month}`, undefined, cookie)).json().rollover;
  return { cookie, id, ids, list, post, rollover };
}

/** A small deterministic generator, so a failing sequence can be replayed from its seed. */
function prng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

function sameAtBoundary(october: { accounts: Row[] }, november: { accounts: Row[] }) {
  const closing = new Map(october.accounts.map((a) => [a.id, a.closingMinor]));
  const opening = new Map(november.accounts.map((a) => [a.id, a.openingMinor]));
  // Every account that closed October with something opens November with exactly that, and the other way round.
  for (const [id, c] of closing) expect({ id, opening: opening.get(id) ?? '0' }).toEqual({ id, opening: c });
  for (const [id, o] of opening) expect({ id, closing: closing.get(id) ?? '0' }).toEqual({ id, closing: o });
}

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('factura-png')]);
const PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF');

function upload(url: string, cookie: string, bytes: Buffer, type: string, filename: string, label?: string) {
  return t.app.inject({
    method: 'POST',
    url,
    payload: bytes,
    headers: { cookie: `${SESSION_COOKIE}=${cookie}`, 'content-type': type, 'x-filename': encodeURIComponent(filename), ...(label ? { 'x-label': encodeURIComponent(label) } : {}) },
  });
}

async function withEntry(email = 'ana@example.com') {
  const p = await space('personal', email);
  const entry = (
    await p.post('entries', {
      date: '2026-11-10',
      description: 'Reparación de nevera',
      lines: [
        { accountId: p.ids.other_expense, direction: 'debit', amountMinor: '450000' },
        { accountId: p.ids.cash, direction: 'credit', amountMinor: '450000' },
      ],
    })
  ).entry.id as string;
  const list = async (cookie = p.cookie) => request('GET', `/v1/spaces/${p.id}/entries/${entry}/attachments`, undefined, cookie);
  return { ...p, entry, list };
}

// The test clock reads 2026-11-14.
describe('US-062 a receipt on the expense it proves', () => {
  afterEach(() => {
    delete process.env.UFE_SPACE_STORAGE_BYTES;
  });

  it('AC-11.4, AC-11.5: attached to the entry, one action away; replaced, the original stays retrievable and the new one is current', async () => {
    const p = await withEntry();
    const attached = await upload(`/v1/spaces/${p.id}/entries/${p.entry}/attachments`, p.cookie, PNG, 'image/png', 'factura nevera.png', 'Factura');
    expect(attached.statusCode).toBe(201);
    const a = attached.json().attachment;
    expect(a).toMatchObject({ entryId: p.entry, label: 'Factura', current: { version: 1, filename: 'factura nevera.png', contentType: 'image/png', current: true } });
    // The same file again is the same attachment, not a second one.
    expect((await upload(`/v1/spaces/${p.id}/entries/${p.entry}/attachments`, p.cookie, PNG, 'image/png', 'otra vez.png')).json().attachment.id).toBe(a.id);

    const replaced = (await upload(`/v1/spaces/${p.id}/attachments/${a.id}/versions`, p.cookie, PDF, 'application/pdf', 'factura-final.pdf')).json().attachment;
    expect(replaced.versions.map((v: { version: number; current: boolean; contentType: string }) => [v.version, v.current, v.contentType])).toEqual([
      [2, true, 'application/pdf'],
      [1, false, 'image/png'],
    ]);
    expect(replaced.current.version).toBe(2);
    const original = await request('GET', `/v1/spaces/${p.id}/attachments/${a.id}/versions/1/file`, undefined, p.cookie);
    expect(original.statusCode).toBe(200);
    expect(original.rawPayload.equals(PNG)).toBe(true);
    expect(original.headers['content-type']).toBe('image/png');
    expect((await request('GET', `/v1/spaces/${p.id}/attachments/${a.id}/versions/2/file`, undefined, p.cookie)).rawPayload.equals(PDF)).toBe(true);
    expect((await upload(`/v1/spaces/${p.id}/attachments/${a.id}/versions`, p.cookie, PDF, 'application/pdf', 'x.pdf')).json().error.code).toBe('same_document');
    expect((await request('GET', `/v1/spaces/${p.id}/attachments/${a.id}/versions/3/file`, undefined, p.cookie)).statusCode).toBe(404);

    // AC-11.5: opening the entry lists its documents, each one a single request from the file.
    expect((await p.list()).json().attachments).toEqual([expect.objectContaining({ id: a.id, current: expect.objectContaining({ version: 2 }) })]);
    // A version cannot be rewritten, even from inside the database.
    await expect(t.db.execute(sql`delete from attachment_versions where attachment_id = ${a.id}`)).rejects.toThrow();
  });

  it('a receipt attached to a purchase is evidence on its entry too', async () => {
    const p = await space('personal', 'luis@example.com');
    const spend = (await p.post('spending', { spentOn: '2026-11-10', paymentAccountId: p.ids.cash, totalMinor: '120000', lines: [{ categoryAccountId: p.ids.food, weight: 1 }] })).spend;
    expect((await upload(`/v1/spaces/${p.id}/spending/${spend.id}/receipts`, p.cookie, PNG, 'image/png', 'super.png')).statusCode).toBe(201);
    const onEntry = (await request('GET', `/v1/spaces/${p.id}/entries/${spend.entryId}/attachments`, undefined, p.cookie)).json().attachments;
    expect(onEntry).toEqual([expect.objectContaining({ entryId: spend.entryId, current: expect.objectContaining({ filename: 'super.png', version: 1 }) })]);
  });

  it('FR-130: the room left is stated before upload, and a file that will not fit is refused with that room named', async () => {
    const p = await withEntry('rosa@example.com');
    const usage = (await request('GET', `/v1/spaces/${p.id}/documents/usage`, undefined, p.cookie)).json().usage;
    expect(usage).toEqual({ usedBytes: 0, limitBytes: 200 * 1024 * 1024, maxFileBytes: 5 * 1024 * 1024 });
    process.env.UFE_SPACE_STORAGE_BYTES = String(PNG.length + 10);
    expect((await upload(`/v1/spaces/${p.id}/entries/${p.entry}/attachments`, p.cookie, PNG, 'image/png', 'a.png')).statusCode).toBe(201);
    const full = await upload(`/v1/spaces/${p.id}/entries/${p.entry}/attachments`, p.cookie, PDF, 'application/pdf', 'b.pdf');
    expect(full.statusCode).toBe(413);
    expect(full.json().error).toMatchObject({ code: 'storage_full', details: { usedBytes: PNG.length, limitBytes: PNG.length + 10, fileBytes: PDF.length } });
    // The same bytes again take no room: they are already stored.
    expect((await upload(`/v1/spaces/${p.id}/entries/${p.entry}/attachments`, p.cookie, PNG, 'image/png', 'a.png')).statusCode).toBe(201);
    expect((await upload(`/v1/spaces/${p.id}/entries/${p.entry}/attachments`, p.cookie, Buffer.from('<svg/>'), 'image/svg+xml', 'x.svg')).statusCode).toBe(415);
  });

  it('US-033: a document on a private entry is as invisible as the entry', async () => {
    const ana = await signedIn('ana@example.com');
    const casa: string = (await request('POST', '/v1/spaces', { kind: 'household', name: 'Casa' }, ana)).json().space.id;
    const pedro = await signedIn('pedro@example.com');
    await request('POST', `/v1/spaces/${casa}/invitations`, { email: 'pedro@example.com', role: 'contributor' }, ana);
    const job = t.mail.jobs.at(-1);
    if (job?.kind !== 'space-invitation') throw new Error('no invitation');
    await request('POST', '/v1/invitations/accept', { token: new URL(job.acceptUrl).searchParams.get('token') }, pedro);
    const wallet = (await request('POST', `/v1/spaces/${casa}/accounts`, { kind: 'cash', name: 'Mi cartera', openingBalanceMinor: '100000', openingDate: '2026-11-01' }, ana, freshKey())).json().account.id;
    const accounts = (await request('GET', `/v1/spaces/${casa}/accounts`, undefined, ana)).json().accounts as { id: string; templateKey: string | null }[];
    const food = accounts.find((a) => a.templateKey === 'food')!.id;
    const entry = (
      await request('POST', `/v1/spaces/${casa}/entries`, { date: '2026-11-05', description: 'Regalo', lines: [{ accountId: food, direction: 'debit', amountMinor: '20000' }, { accountId: wallet, direction: 'credit', amountMinor: '20000' }] }, ana, freshKey())
    ).json().entry.id;
    const a = (await upload(`/v1/spaces/${casa}/entries/${entry}/attachments`, ana, PNG, 'image/png', 'regalo.png')).json().attachment;
    expect((await request('GET', `/v1/spaces/${casa}/entries/${entry}/attachments`, undefined, pedro)).statusCode).toBe(404);
    expect((await request('GET', `/v1/spaces/${casa}/attachments/${a.id}/versions/1/file`, undefined, pedro)).statusCode).toBe(404);
    expect((await upload(`/v1/spaces/${casa}/attachments/${a.id}/versions`, pedro, PDF, 'application/pdf', 'x.pdf')).statusCode).toBe(404);
  });
});
