import { createHash } from 'node:crypto';
import { crc32, inflateRawSync } from 'node:zlib';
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
const freshKey = () => `evidence-test-${++keys}-0000`;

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
const PDF2 = Buffer.from('%PDF-1.7\n% factura final\n%%EOF');

/** Reads a ZIP the way an unzip tool does — central directory first — and checks every file's CRC. */
function unzip(archive: Buffer): Map<string, Buffer> {
  const end = archive.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = archive.readUInt16LE(end + 10);
  let at = archive.readUInt32LE(end + 16);
  const files = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    expect(archive.readUInt32LE(at)).toBe(0x02014b50);
    const method = archive.readUInt16LE(at + 10);
    const crc = archive.readUInt32LE(at + 16);
    const compressed = archive.readUInt32LE(at + 20);
    const nameLength = archive.readUInt16LE(at + 28);
    const offset = archive.readUInt32LE(at + 42);
    const name = archive.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    const localName = archive.readUInt16LE(offset + 26);
    const start = offset + 30 + localName + archive.readUInt16LE(offset + 28);
    const raw = archive.subarray(start, start + compressed);
    const data = method === 8 ? inflateRawSync(raw) : Buffer.from(raw);
    expect(crc32(data)).toBe(crc);
    files.set(name, data);
    at += 46 + nameLength + archive.readUInt16LE(at + 30) + archive.readUInt16LE(at + 32);
  }
  return files;
}

function upload(url: string, cookie: string, bytes: Buffer, type: string, filename: string, label?: string) {
  return t.app.inject({
    method: 'POST',
    url,
    payload: bytes,
    headers: { cookie: `${SESSION_COOKIE}=${cookie}`, 'content-type': type, 'x-filename': encodeURIComponent(filename), ...(label ? { 'x-label': encodeURIComponent(label) } : {}) },
  });
}

async function books(email = 'ana@example.com') {
  const p = await space('personal', email);
  const entry = async (date: string, description: string, amountMinor: string) =>
    (
      await p.post('entries', {
        date,
        description,
        lines: [
          { accountId: p.ids.food, direction: 'debit', amountMinor },
          { accountId: p.ids.cash, direction: 'credit', amountMinor },
        ],
      })
    ).entry.id as string;
  const pack = (body: Record<string, unknown>, cookie = p.cookie) => request('POST', `/v1/spaces/${p.id}/evidence`, body, cookie);
  return { ...p, entry, pack };
}

// The test clock reads 2026-11-14.
describe('US-063 an evidence package for the accountant', () => {
  it('FR-127: the period’s entries, every version of their documents, and a manifest that names each file by its hash', async () => {
    const b = await books();
    const october = await b.entry('2026-10-30', 'Compra de octubre', '100000');
    const november = await b.entry('2026-11-05', 'Supermercado', '650000');
    await b.entry('2026-11-08', 'Colmado', '35000');
    await upload(`/v1/spaces/${b.id}/entries/${october}/attachments`, b.cookie, PDF, 'application/pdf', 'octubre.pdf');
    const a = (await upload(`/v1/spaces/${b.id}/entries/${november}/attachments`, b.cookie, PNG, 'image/png', 'recibo súper.png', 'Factura')).json().attachment;
    await upload(`/v1/spaces/${b.id}/attachments/${a.id}/versions`, b.cookie, PDF2, 'application/pdf', 'factura final.pdf');

    const summary = (await request('POST', `/v1/spaces/${b.id}/evidence/summary`, { from: '2026-11-01', to: '2026-11-14' }, b.cookie)).json().summary;
    expect(summary).toEqual({ from: '2026-11-01', to: '2026-11-14', entries: 2, documents: 2, documentBytes: PNG.length + PDF2.length });

    const res = await b.pack({ from: '2026-11-01', to: '2026-11-14', names: { food: 'Comida', cash: 'Efectivo' }, labels: { title: 'Evidence package' } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/zip');
    expect(res.headers['content-disposition']).toBe('attachment; filename="evidencia-2026-11-01-2026-11-14.zip"');
    const files = unzip(res.rawPayload);
    const manifest = JSON.parse(files.get('manifest.json')!.toString('utf8'));
    expect(manifest).toMatchObject({ format: 'ufe-evidence-1', period: { from: '2026-11-01', to: '2026-11-14' }, totals: { entries: 2, lines: 4, documents: 2, debitMinor: '685000', creditMinor: '685000' } });
    // Only the period: October's entry and its document stay out.
    expect(manifest.entries.map((e: { description: string }) => e.description)).toEqual(['Supermercado', 'Colmado']);
    const docs = manifest.entries[0].documents as { version: number; current: boolean; path: string; sha256: string; label: string }[];
    expect(docs.map((d) => [d.version, d.current, d.label])).toEqual([
      [1, false, 'Factura'],
      [2, true, 'Factura'],
    ]);
    expect(files.get(docs[0]!.path)!.equals(PNG)).toBe(true);
    expect(files.get(docs[1]!.path)!.equals(PDF2)).toBe(true);
    expect(docs[1]!.path).toMatch(/^documents\/2026-11-05_[0-9a-f]{8}_[0-9a-f]{8}_v2_factura final\.pdf$/);
    // Every other file is listed with a hash a reviewer can check without UFE.
    expect(manifest.files.map((f: { path: string }) => f.path).sort()).toEqual([...files.keys()].filter((k) => k !== 'manifest.json').sort());
    for (const f of manifest.files as { path: string; sha256: string; sizeBytes: number }[]) {
      expect(createHash('sha256').update(files.get(f.path)!).digest('hex')).toBe(f.sha256);
      expect(files.get(f.path)!.length).toBe(f.sizeBytes);
    }
    // The spreadsheet: one row per line, exact amounts, accounts named in the reader's words.
    const csv = files.get('entries.csv')!.toString('utf8');
    expect(csv).toContain('2026-11-05,');
    expect(csv).toContain(',Comida,6500.00,,DOP,1');
    expect(csv).toContain(',Efectivo,,6500.00,DOP,1');
    // The cover page links every document inside the package, and runs nothing.
    const html = files.get('index.html')!.toString('utf8');
    expect(html).toContain('Evidence package');
    expect(html).toContain(encodeURI(docs[1]!.path));
    expect(html).not.toMatch(/<script/i);
  });

  it('refuses a period it cannot honestly cover', async () => {
    const b = await books('luis@example.com');
    expect((await b.pack({ from: '2026-11-10', to: '2026-11-01' })).json().error.code).toBe('period_invalid');
    expect((await b.pack({ from: '2025-01-01', to: '2026-11-01' })).json().error.code).toBe('period_too_long');
    expect((await b.pack({ from: '2026-11-01', to: '2026-11-20' })).json().error.code).toBe('date_in_future');
    // An empty period is still a package — with nothing in it, said so.
    const empty = unzip((await b.pack({ from: '2026-01-01', to: '2026-01-31' })).rawPayload);
    expect(JSON.parse(empty.get('manifest.json')!.toString()).totals).toMatchObject({ entries: 0, documents: 0 });
  });

  it('US-033: holds only what the person asking may see', async () => {
    const ana = await signedIn('ana@example.com');
    const casa: string = (await request('POST', '/v1/spaces', { kind: 'household', name: 'Casa' }, ana)).json().space.id;
    const pedro = await signedIn('pedro@example.com');
    await request('POST', `/v1/spaces/${casa}/invitations`, { email: 'pedro@example.com', role: 'contributor' }, ana);
    const job = t.mail.jobs.at(-1);
    if (job?.kind !== 'space-invitation') throw new Error('no invitation');
    await request('POST', '/v1/invitations/accept', { token: new URL(job.acceptUrl).searchParams.get('token') }, pedro);
    const wallet = (await request('POST', `/v1/spaces/${casa}/accounts`, { kind: 'cash', name: 'Mi cartera', openingBalanceMinor: '100000', openingDate: '2026-11-01' }, ana, freshKey())).json().account.id;
    const accounts = (await request('GET', `/v1/spaces/${casa}/accounts`, undefined, ana)).json().accounts as { id: string; templateKey: string | null }[];
    const food = accounts.find((x) => x.templateKey === 'food')!.id;
    const entry = (await request('POST', `/v1/spaces/${casa}/entries`, { date: '2026-11-05', description: 'Regalo privado', lines: [{ accountId: food, direction: 'debit', amountMinor: '20000' }, { accountId: wallet, direction: 'credit', amountMinor: '20000' }] }, ana, freshKey())).json().entry.id;
    await upload(`/v1/spaces/${casa}/entries/${entry}/attachments`, ana, PNG, 'image/png', 'regalo.png');
    const forAna = unzip((await request('POST', `/v1/spaces/${casa}/evidence`, { from: '2026-11-01', to: '2026-11-14' }, ana)).rawPayload);
    const forPedro = unzip((await request('POST', `/v1/spaces/${casa}/evidence`, { from: '2026-11-01', to: '2026-11-14' }, pedro)).rawPayload);
    expect(JSON.parse(forAna.get('manifest.json')!.toString()).totals.documents).toBe(1);
    const pedroManifest = JSON.parse(forPedro.get('manifest.json')!.toString());
    expect(pedroManifest.entries.map((e: { description: string }) => e.description)).not.toContain('Regalo privado');
    expect(pedroManifest.totals.documents).toBe(0);
  });
});
