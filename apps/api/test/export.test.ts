import { createHash } from 'node:crypto';
import { crc32, inflateRawSync } from 'node:zlib';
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
const freshKey = () => `export-test-${++keys}-0000`;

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
const PDF = Buffer.from('%PDF-1.7\n% factura final\n%%EOF');

function unzip(archive: Buffer): Map<string, Buffer> {
  const end = archive.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = archive.readUInt16LE(end + 10);
  let at = archive.readUInt32LE(end + 16);
  const files = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    const method = archive.readUInt16LE(at + 10);
    const crc = archive.readUInt32LE(at + 16);
    const compressed = archive.readUInt32LE(at + 20);
    const nameLength = archive.readUInt16LE(at + 28);
    const offset = archive.readUInt32LE(at + 42);
    const name = archive.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    const start = offset + 30 + archive.readUInt16LE(offset + 26) + archive.readUInt16LE(offset + 28);
    const raw = archive.subarray(start, start + compressed);
    const data = method === 8 ? inflateRawSync(raw) : Buffer.from(raw);
    expect(crc32(data)).toBe(crc);
    files.set(name, data);
    at += 46 + nameLength + archive.readUInt16LE(at + 30) + archive.readUInt16LE(at + 32);
  }
  return files;
}

function upload(url: string, cookie: string, bytes: Buffer, type: string, filename: string) {
  return t.app.inject({ method: 'POST', url, payload: bytes, headers: { cookie: `${SESSION_COOKIE}=${cookie}`, 'content-type': type, 'x-filename': encodeURIComponent(filename) } });
}

const rows = (files: Map<string, Buffer>, table: string, prefix = '') =>
  (files.get(`${prefix}data/${table}.ndjson`)?.toString('utf8').trim().split('\n') ?? []).filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);

async function populated() {
  const b = await space('business');
  await b.post('debts', { lender: 'Banco Popular', principalMinor: '20000000', annualRateBps: 1800, startsOn: '2026-10-01', receivedIntoAccountId: b.ids.bank });
  const customer = (await b.post('customers', { name: 'Ferretería Juan' })).customer.id;
  const sale = (await b.post('sales', { kind: 'credit', customerId: customer, soldOn: '2026-10-20', lines: [{ description: 'Cemento', quantity: '10', unitPriceMinor: '50000' }] })).sale;
  await b.post(`sales/${sale.id}/payments`, { amountMinor: '200000', moneyAccountId: b.ids.cash_register, paidOn: '2026-11-01' });
  const supplier = (await b.post('suppliers', { name: 'Distribuidora Corripio' })).supplier.id;
  await b.post('bills', { supplierId: supplier, billedOn: '2026-11-02', lines: [{ description: 'Mercancía', amountMinor: '300000', expenseAccountId: b.ids.other_expense }] });
  await b.post('obligations', { kind: 'recurring_bill', payee: 'Alquiler del local', amountMinor: '2500000', cadence: 'monthly', dayOfMonth: 5, startsOn: '2026-11-05' });
  const asset = (await b.post('assets', { description: 'Nevera exhibidora', category: 'equipment', acquiredOn: '2025-06-01', costMinor: '9000000' })).asset.id;
  await request('POST', '/v1/spaces/' + b.id + '/invitations', { email: 'luis@example.com', role: 'viewer' }, b.cookie);
  const saleEntry = ((await t.db.execute(sql`select entry_id from sales where id = ${sale.id}`)).rows[0] as { entry_id: string }).entry_id;
  const a = (await upload(`/v1/spaces/${b.id}/entries/${saleEntry}/attachments`, b.cookie, PNG, 'image/png', 'factura cemento.png')).json().attachment;
  await upload(`/v1/spaces/${b.id}/attachments/${a.id}/versions`, b.cookie, PDF, 'application/pdf', 'factura final.pdf');
  return { ...b, asset, sale };
}

// The test clock reads 2026-11-14.
describe('US-065 everything, taken with you', () => {
  it('FR-131: every table of the space, each row as stored, every document, and a manifest that checks out', async () => {
    const b = await populated();
    const res = await request('POST', `/v1/spaces/${b.id}/export`, { names: { bank: 'Banco' } }, b.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/zip');
    expect(res.headers['content-disposition']).toBe('attachment; filename="ufe-business-colmado-dona-rosa-2026-11-14.zip"');
    const files = unzip(res.rawPayload);
    const manifest = JSON.parse(files.get('manifest.json')!.toString('utf8'));
    expect(manifest).toMatchObject({ format: 'ufe-export-1', space: { id: b.id, kind: 'business', name: 'Colmado Doña Rosa', functionalCurrency: 'DOP' } });

    // Every table that holds something of this space is there — including those that hang off others.
    const tables = Object.fromEntries((manifest.tables as { name: string; rows: number }[]).map((x) => [x.name, x.rows]));
    for (const name of ['accounts', 'journal_entries', 'journal_lines', 'sales', 'sale_lines', 'sale_payments', 'supplier_bills', 'supplier_bill_lines', 'debts', 'obligations', 'assets', 'customers', 'suppliers', 'attachments', 'attachment_versions', 'documents', 'memberships', 'invitations']) {
      expect(tables[name], name).toBeGreaterThan(0);
    }
    // Exactly the rows the database has for this space, no more, no fewer.
    const count = async (q: ReturnType<typeof sql>) => Number(((await t.db.execute(q)).rows[0] as { n: string }).n);
    expect(tables.journal_entries).toBe(await count(sql`select count(*) as n from journal_entries where space_id = ${b.id}`));
    expect(tables.journal_lines).toBe(await count(sql`select count(*) as n from journal_lines l join journal_entries e on e.id = l.entry_id where e.space_id = ${b.id}`));
    expect(tables.attachment_versions).toBe(2);
    // Amounts exact, as stored.
    expect(rows(files, 'debts')[0]).toMatchObject({ principal_minor: 20000000, lender: 'Banco Popular' });

    // Nothing secret: no password, no token, no document bytes in the data.
    for (const [path, data] of files) {
      if (!path.startsWith('data/')) continue;
      expect(data.toString('utf8'), path).not.toMatch(/"(password_hash|token_hash|content)":/);
    }
    expect(files.has('data/users.ndjson')).toBe(false);
    expect(files.has('data/sessions.ndjson')).toBe(false);

    // Documents: every version's bytes, matching the checksum they were stored under.
    expect(manifest.documents).toHaveLength(2);
    for (const d of manifest.documents as { path: string; sha256: string }[]) expect(createHash('sha256').update(files.get(d.path)!).digest('hex')).toBe(d.sha256);
    // And every file in the archive is listed with a hash that matches.
    for (const f of manifest.files as { path: string; sha256: string; sizeBytes: number }[]) {
      expect(createHash('sha256').update(files.get(f.path)!).digest('hex')).toBe(f.sha256);
      expect(files.get(f.path)!.length).toBe(f.sizeBytes);
    }
    // What each account holds, to check a re-import against (US-066).
    const live = (await b.list()).filter((x) => !(x as { isGroup?: boolean }).isGroup);
    const exported = new Map((manifest.balances as { accountId: string; balanceMinor: string }[]).map((x) => [x.accountId, x.balanceMinor]));
    const bank = live.find((x) => x.templateKey === 'bank')!;
    expect(exported.get(bank.id)).toBe(bank.balanceMinor);
  });

  it('FR-134: a spreadsheet per entity — in the archive and on its own', async () => {
    const b = await populated();
    const files = unzip((await request('POST', `/v1/spaces/${b.id}/export`, { names: { bank: 'Banco', sales: 'Ventas' } }, b.cookie)).rawPayload);
    for (const e of ['accounts', 'entries', 'obligations', 'assets', 'documents']) expect(files.has(`csv/${e}.csv`), e).toBe(true);
    expect(files.get('csv/obligations.csv')!.toString('utf8')).toContain('Alquiler del local,recurring_bill,25000.00,monthly,5,2026-11-05');
    expect(files.get('csv/assets.csv')!.toString('utf8')).toContain('Nevera exhibidora,equipment,2025-06-01,90000.00');
    const entries = await request('POST', `/v1/spaces/${b.id}/export/entries.csv`, { names: { sales: 'Ventas' } }, b.cookie);
    expect(entries.statusCode).toBe(200);
    expect(entries.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(entries.body).toContain(',Ventas,,5000.00,DOP');
    expect((await request('POST', `/v1/spaces/${b.id}/export/payslips`, {}, b.cookie)).statusCode).toBe(404);
  });

  it('AC-12.2, FR-133: free and ungated — a brand-new user takes everything, every space in its own folder', async () => {
    const p = await space('personal', 'ana@example.com');
    const casa = (await request('POST', '/v1/spaces', { kind: 'household', name: 'Casa Pérez' }, p.cookie)).json().space.id as string;
    const res = await request('POST', '/v1/export', {}, p.cookie);
    expect(res.statusCode).toBe(200);
    expect(JSON.stringify(res.headers)).not.toMatch(/upgrade|plan|premium/i);
    const files = unzip(res.rawPayload);
    const manifests = [...files.keys()].filter((k) => k.endsWith('/manifest.json'));
    expect(manifests).toHaveLength(2);
    expect(manifests.some((k) => k.startsWith(`household-casa-perez-${casa.slice(0, 8)}/`))).toBe(true);
    expect(manifests.some((k) => k.startsWith(`personal-${p.id.slice(0, 8)}/`))).toBe(true);
  });

  it('US-033: an export holds what the person exporting may see — a member’s private entry stays theirs', async () => {
    const ana = await signedIn('ana@example.com');
    const casa: string = (await request('POST', '/v1/spaces', { kind: 'household', name: 'Casa' }, ana)).json().space.id;
    const pedro = await signedIn('pedro@example.com');
    await request('POST', `/v1/spaces/${casa}/invitations`, { email: 'pedro@example.com', role: 'administrator' }, ana);
    const job = t.mail.jobs.at(-1);
    if (job?.kind !== 'space-invitation') throw new Error('no invitation');
    await request('POST', '/v1/invitations/accept', { token: new URL(job.acceptUrl).searchParams.get('token') }, pedro);
    const wallet = (await request('POST', `/v1/spaces/${casa}/accounts`, { kind: 'cash', name: 'Mi cartera', openingBalanceMinor: '100000', openingDate: '2026-11-01' }, ana, freshKey())).json().account.id;
    const forAna = unzip((await request('POST', `/v1/spaces/${casa}/export`, {}, ana)).rawPayload);
    const forPedro = unzip((await request('POST', `/v1/spaces/${casa}/export`, {}, pedro)).rawPayload);
    expect(rows(forAna, 'accounts').map((r) => r.id)).toContain(wallet);
    expect(rows(forPedro, 'accounts').map((r) => r.id)).not.toContain(wallet);
    expect(rows(forPedro, 'journal_entries').map((r) => r.description)).not.toContain('Saldo inicial: Mi cartera');
  });
});
