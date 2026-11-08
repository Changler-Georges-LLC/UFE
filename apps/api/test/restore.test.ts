import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { unzip as unzipArchive, zip } from '../src/documents/zip';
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
const freshKey = () => `restore-test-${++keys}-0000`;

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

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('factura-png')]);
const PDF = Buffer.from('%PDF-1.7\n% factura final\n%%EOF');
const sha = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');

function upload(url: string, cookie: string, bytes: Buffer, type: string, filename: string) {
  return t.app.inject({ method: 'POST', url, payload: bytes, headers: { cookie: `${SESSION_COOKIE}=${cookie}`, 'content-type': type, 'x-filename': encodeURIComponent(filename) } });
}

const restore = (cookie: string, archive: Buffer) =>
  t.app.inject({ method: 'POST', url: '/v1/restore', payload: archive, headers: { cookie: `${SESSION_COOKIE}=${cookie}`, 'content-type': 'application/zip' } });

const exportOf = async (cookie: string, spaceId: string) => (await request('POST', `/v1/spaces/${spaceId}/export`, {}, cookie)).rawPayload;
const manifestOf = (archive: Buffer, prefix = '') => JSON.parse(unzipArchive(archive, 1e9).find((f) => f.path === `${prefix}manifest.json`)!.data.toString('utf8'));
const count = async (q: ReturnType<typeof sql>) => Number(((await t.db.execute(q)).rows[0] as { n: string }).n);

/** A business with a bit of everything: a closed month, a reversal, goal history, a valued asset, documents. */
async function populated() {
  const b = await space('business');
  await b.post('debts', { lender: 'Banco Popular', principalMinor: '20000000', annualRateBps: 1800, startsOn: '2026-10-01', receivedIntoAccountId: b.ids.bank });
  await b.post('reconciliations', { accountId: b.ids.bank, periodStart: '2026-10-01', periodEnd: '2026-10-31', statementClosingMinor: '20000000' });
  const closed = await request('POST', `/v1/spaces/${b.id}/periods/closes`, { month: '2026-10' }, b.cookie, freshKey());
  if (closed.statusCode !== 201) throw new Error(`close: ${closed.body}`);
  const customer = (await b.post('customers', { name: 'Ferretería Juan' })).customer.id;
  const sale = (await b.post('sales', { kind: 'credit', customerId: customer, soldOn: '2026-11-03', lines: [{ description: 'Cemento', quantity: '10', unitPriceMinor: '50000' }] })).sale;
  await b.post(`sales/${sale.id}/payments`, { amountMinor: '200000', moneyAccountId: b.ids.cash_register, paidOn: '2026-11-04' });
  const supplier = (await b.post('suppliers', { name: 'Distribuidora Corripio' })).supplier.id;
  await b.post('bills', { supplierId: supplier, billedOn: '2026-11-05', lines: [{ description: 'Mercancía', amountMinor: '300000', expenseAccountId: b.ids.other_expense }] });
  await b.post('obligations', { kind: 'recurring_bill', payee: 'Alquiler del local', amountMinor: '2500000', cadence: 'monthly', dayOfMonth: 5, startsOn: '2026-11-05' });
  const asset = (await b.post('assets', { description: 'Nevera exhibidora', category: 'equipment', acquiredOn: '2025-06-01', costMinor: '9000000' })).asset.id;
  await b.post(`assets/${asset}/valuations`, { basis: 'estimate', amountMinor: '7000000', valuedOn: '2026-11-01' });
  const goal = (await b.post('goals', { name: 'Nevera nueva', targetMinor: '15000000', targetDate: '2027-06-30' })).goal.id;
  await request('PATCH', `/v1/spaces/${b.id}/goals/${goal}`, { targetMinor: '16000000' }, b.cookie);
  const wrong = (await b.post('entries', { date: '2026-11-06', description: 'Pago equivocado', lines: [{ accountId: b.ids.other_expense, direction: 'debit', amountMinor: '12345' }, { accountId: b.ids.cash_register, direction: 'credit', amountMinor: '12345' }] })).entry.id;
  await b.post(`entries/${wrong}/reversal`, { reason: 'wrong_amount' });
  const saleEntry = ((await t.db.execute(sql`select entry_id from sales where id = ${sale.id}`)).rows[0] as { entry_id: string }).entry_id;
  const a = (await upload(`/v1/spaces/${b.id}/entries/${saleEntry}/attachments`, b.cookie, PNG, 'image/png', 'factura cemento.png')).json().attachment;
  await upload(`/v1/spaces/${b.id}/attachments/${a.id}/versions`, b.cookie, PDF, 'application/pdf', 'factura final.pdf');
  return { ...b, sale, asset, goal };
}

/** The figures a person reads, by account code rather than id — ids are new after a restore. */
async function figures(cookie: string, spaceId: string) {
  const get = async (path: string) => (await request('GET', `/v1/spaces/${spaceId}/${path}`, undefined, cookie)).json();
  const accounts = ((await get('accounts')).accounts as { code: string; balanceMinor: string }[]).map((a) => [a.code, a.balanceMinor]).sort();
  const rollover = ((await get('periods/rollover?month=2026-11')).rollover.accounts as { code: string; openingMinor: string; closingMinor: string }[]).map((a) => [a.code, a.openingMinor, a.closingMinor]).sort();
  const statements = (await get('periods/statements?month=2026-10'));
  return { accounts, rollover, label: statements.label, statementsHash: statements.statementsHash, ageing: (await get('receivables/ageing?asOf=2026-11-14')).totals };
}

// The test clock reads 2026-11-14.
describe('US-066 an export that restores exactly', () => {
  it('AC-12.1, FR-132: a populated space comes back in a fresh space — every figure reconciles, every checksum matches', async () => {
    const b = await populated();
    const before = await figures(b.cookie, b.id);
    const archive = await exportOf(b.cookie, b.id);
    const res = await restore(b.cookie, archive);
    expect(res.statusCode, res.body).toBe(201);
    const [restored] = res.json().spaces;
    expect(restored).toMatchObject({ kind: 'business', name: 'Colmado Doña Rosa', from: { spaceId: b.id } });
    expect(restored.id).not.toBe(b.id);
    expect(restored.balancesChecked).toBeGreaterThan(0);
    expect(restored.documentsChecked).toBe(2);

    // What the person sees is the same, figure for figure — and the closed month is still closed, same hash.
    const after = await figures(b.cookie, restored.id);
    expect(after).toEqual(before);
    expect(after.label).toBe('closed');

    // An export of the restored space matches the first one: rows, balances, documents.
    const again = manifestOf(await exportOf(b.cookie, restored.id));
    const first = manifestOf(archive);
    const tables = (m: { tables: { name: string; rows: number }[] }) => m.tables.filter((x) => !['memberships', 'invitations', 'access_audit', 'audit_events'].includes(x.name)).map((x) => [x.name, x.rows]);
    expect(tables(again)).toEqual(tables(first));
    const balances = (m: { balances: { code: string; balanceMinor: string }[] }) => m.balances.map((x) => [x.code, x.balanceMinor]);
    expect(balances(again)).toEqual(balances(first));
    expect(again.documents.map((d: { sha256: string }) => d.sha256).sort()).toEqual(first.documents.map((d: { sha256: string }) => d.sha256).sort());

    // The documents themselves: the restored attachment serves the same bytes.
    const docs = (await request('GET', `/v1/spaces/${restored.id}/documents?kind=entry`, undefined, b.cookie)).json().documents;
    const current = docs[0].current;
    const file = await request('GET', `/v1/spaces/${restored.id}/attachments/${docs[0].id}/versions/${current.version}/file`, undefined, b.cookie);
    expect(sha(file.rawPayload)).toBe(sha(PDF));

    // Goal history and valuations keep their order; the reversal still points at its entry.
    const goal = (await request('GET', `/v1/spaces/${restored.id}/goals`, undefined, b.cookie)).json().goals[0];
    expect(goal.targetMinor).toBe('16000000');
    expect(await count(sql`select count(*) as n from journal_entries r join journal_entries o on o.id = r.reverses_entry_id where r.space_id = ${restored.id} and o.space_id = ${restored.id}`)).toBe(1);

    // The original space is untouched.
    expect(await figures(b.cookie, b.id)).toEqual(before);
  });

  it('a closed month stays closed after a restore: nothing can be posted into it', async () => {
    const b = await populated();
    const restored = (await restore(b.cookie, await exportOf(b.cookie, b.id))).json().spaces[0].id;
    const accounts = (await request('GET', `/v1/spaces/${restored}/accounts`, undefined, b.cookie)).json().accounts as { id: string; templateKey: string | null }[];
    const id = (k: string) => accounts.find((a) => a.templateKey === k)!.id;
    const late = await request('POST', `/v1/spaces/${restored}/entries`, { date: '2026-10-15', description: 'Tarde', lines: [{ accountId: id('other_expense'), direction: 'debit', amountMinor: '100' }, { accountId: id('cash_register'), direction: 'credit', amountMinor: '100' }] }, b.cookie, freshKey());
    expect(late.statusCode).toBe(409);
    expect(late.json().error.code).toBe('period_locked');
  });

  it('a personal export goes back into a new account’s personal space — once, while it is still empty', async () => {
    const p = await space('personal', 'ana@example.com');
    await request('POST', `/v1/spaces/${p.id}/accounts`, { kind: 'bank', name: 'Popular nómina', openingBalanceMinor: '4500000', openingDate: '2026-11-01' }, p.cookie, freshKey());
    const archive = (await request('POST', '/v1/export', {}, p.cookie)).rawPayload;
    const before = (await p.list()).map((a) => [a.balanceMinor, (a as unknown as { name: string | null }).name]).sort();

    const bea = await signedIn('bea@example.com');
    const res = await restore(bea, archive);
    expect(res.statusCode, res.body).toBe(201);
    const [restored] = res.json().spaces;
    const beaPersonal = (await request('GET', '/v1/spaces', undefined, bea)).json().spaces.find((s: { kind: string }) => s.kind === 'personal').id;
    expect(restored.id).toBe(beaPersonal);
    const after = ((await request('GET', `/v1/spaces/${beaPersonal}/accounts`, undefined, bea)).json().accounts as { balanceMinor: string; name: string | null }[]).map((a) => [a.balanceMinor, a.name]).sort();
    expect(after).toEqual(before);

    // Now it holds records: a second restore is refused, and nothing changes.
    const twice = await restore(bea, archive);
    expect(twice.statusCode).toBe(409);
    expect(twice.json().error.code).toBe('personal_space_not_empty');
    // Ana's own personal space is not empty either.
    expect((await restore(p.cookie, archive)).json().error.code).toBe('personal_space_not_empty');
  });

  it('AC-12.1: an archive that does not check out is refused, and nothing is kept', async () => {
    const b = await populated();
    const archive = await exportOf(b.cookie, b.id);
    const spacesBefore = await count(sql`select count(*) as n from spaces`);
    const files = unzipArchive(archive, 1e9);
    const manifest = JSON.parse(files.find((f) => f.path === 'manifest.json')!.data.toString('utf8'));

    // One amount changed in the data, the manifest left alone: the checksum gives it away.
    const lines = files.find((f) => f.path === 'data/journal_lines.ndjson')!;
    const text = lines.data.toString('utf8');
    // The loan: one debit and one credit of the same amount, so every entry still balances after the change.
    const original = '20000000';
    expect(text).toContain(`"amount_minor": ${original}`);
    const tampered = files.map((f) => (f === lines ? { path: f.path, data: Buffer.from(text.replaceAll(`"amount_minor": ${original}`, `"amount_minor": ${original}1`)) } : f));
    const damaged = await restore(b.cookie, zip(tampered, new Date()));
    expect(damaged.statusCode).toBe(422);
    expect(damaged.json().error).toMatchObject({ code: 'archive_damaged', details: { path: 'data/journal_lines.ndjson' } });

    // The same change with the manifest's checksum redone: every entry still balances, but the figures
    // no longer reconcile with what the manifest recorded — refused, and rolled back.
    const changed = tampered.find((f) => f.path === 'data/journal_lines.ndjson')!.data;
    const forged = { ...manifest, files: manifest.files.map((f: { path: string }) => (f.path === 'data/journal_lines.ndjson' ? { ...f, sizeBytes: changed.length, sha256: sha(changed) } : f)) };
    const reforged = tampered.map((f) => (f.path === 'manifest.json' ? { path: f.path, data: Buffer.from(JSON.stringify(forged)) } : f));
    const mismatch = await restore(b.cookie, zip(reforged, new Date()));
    expect(mismatch.statusCode).toBe(422);
    expect(mismatch.json().error.code).toBe('restore_mismatch');

    // A document swapped for other bytes.
    const doc = manifest.documents[0];
    const swapped = files.map((f) => (f.path === doc.path ? { path: f.path, data: Buffer.from('%PDF-1.7\n% otra cosa') } : f));
    expect((await restore(b.cookie, zip(swapped, new Date()))).json().error.code).toBe('archive_damaged');

    // Not an archive at all, and an archive that is not a UFE export.
    const notZip = await t.app.inject({ method: 'POST', url: '/v1/restore', payload: Buffer.from('hola'), headers: { cookie: `${SESSION_COOKIE}=${b.cookie}`, 'content-type': 'application/zip' } });
    expect(notZip.json().error.code).toBe('archive_unreadable');
    expect((await restore(b.cookie, zip([{ path: 'notas.txt', data: Buffer.from('hola') }], new Date()))).json().error.code).toBe('archive_not_ufe');

    expect(await count(sql`select count(*) as n from spaces`)).toBe(spacesBefore);
  });

  it('every space of an "everything" export comes back; a space with other members is refused for now', async () => {
    const ana = await signedIn('ana@example.com');
    const casa: string = (await request('POST', '/v1/spaces', { kind: 'household', name: 'Casa Pérez' }, ana)).json().space.id;
    await request('POST', `/v1/spaces/${casa}/accounts`, { kind: 'cash', name: 'Caja de la casa', openingBalanceMinor: '300000', openingDate: '2026-11-01' }, ana, freshKey());
    const everything = (await request('POST', '/v1/export', {}, ana)).rawPayload;

    const bea = await signedIn('bea@example.com');
    const res = await restore(bea, everything);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().spaces.map((s: { kind: string }) => s.kind).sort()).toEqual(['household', 'personal']);
    const home = res.json().spaces.find((s: { kind: string }) => s.kind === 'household');
    expect(home.name).toBe('Casa Pérez');
    const cash = ((await request('GET', `/v1/spaces/${home.id}/accounts`, undefined, bea)).json().accounts as { name: string | null; balanceMinor: string }[]).find((a) => a.name === 'Caja de la casa');
    expect(cash?.balanceMinor).toBe('300000');

    // Pedro joins Casa Pérez: its books now belong to two people and cannot be restored by one.
    const pedro = await signedIn('pedro@example.com');
    await request('POST', `/v1/spaces/${casa}/invitations`, { email: 'pedro@example.com', role: 'administrator' }, ana);
    const job = t.mail.jobs.at(-1);
    if (job?.kind !== 'space-invitation') throw new Error('no invitation');
    await request('POST', '/v1/invitations/accept', { token: new URL(job.acceptUrl).searchParams.get('token') }, pedro);
    const shared = await restore(ana, await exportOf(ana, casa));
    expect(shared.statusCode).toBe(422);
    expect(shared.json().error.code).toBe('restore_one_person');
  });
});
