import { eq } from 'drizzle-orm';
import { journalEntries } from '../src/db/schema';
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
const freshKey = () => `file-test-${++keys}-0000`;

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

type Batch = { id: string; status: string; rowCount: number; confirmedCount: number; writtenCount: number; alreadyRecordedCount: number; progress: { done: number; total: number }; unreadable: { line: number; reason: string }[] };

const FILE = [
  'Fecha,Descripción,Monto',
  '01/11/2026,Salario noviembre,40000.00',
  '02/11/2026,Supermercado Nacional,-6500.00',
  '03/11/2026,Café,-50.00',
  '03/11/2026,Café,-50.00',
  '04/11/2026,Farmacia Carol,-1200.50',
  '31/11/2026,Fecha imposible,-10.00',
].join('\n');

async function files(email = 'ana@example.com') {
  const p = await space('personal', email);
  const cash = p.ids.cash!;
  const preview = async (csv: string, mapping?: Record<string, number>) =>
    (await request('POST', `/v1/spaces/${p.id}/imports/file/preview`, { moneyAccountId: cash, csv, fileName: 'banco.csv', ...(mapping ? { mapping } : {}) }, p.cookie)).json();
  const start = async (csv: string, mapping?: Record<string, number>): Promise<Batch> => {
    const res = await request('POST', `/v1/spaces/${p.id}/imports/file`, { moneyAccountId: cash, csv, fileName: 'banco.csv', ...(mapping ? { mapping } : {}) }, p.cookie, freshKey());
    if (res.statusCode !== 201) throw new Error(res.body);
    return res.json().batch;
  };
  const step = async (id: string): Promise<Batch> => (await request('POST', `/v1/spaces/${p.id}/imports/${id}/continue`, {}, p.cookie)).json().batch;
  const entries = async () => (await t.db.select({ id: journalEntries.id }).from(journalEntries).where(eq(journalEntries.spaceId, p.id))).length;
  const balance = async (id: string) => (await p.list()).find((a) => a.id === id)!.balanceMinor;
  return { ...p, cash, preview, start, step, entries, balance };
}

// The test clock reads 2026-11-14.
describe('US-061 a spreadsheet or bank file, mapped and brought in', () => {
  it('AC-11.3, AC-11.7: previews with the unreadable line named; the same file brought in twice writes nothing the second time', async () => {
    const f = await files();
    const before = await f.entries();
    const { preview } = await f.preview(FILE);
    expect(preview).toMatchObject({
      header: ['Fecha', 'Descripción', 'Monto'],
      mapping: { date: 0, description: 1, amount: 2 },
      mappingComplete: true,
      counts: { readable: 5, new: 5, alreadyRecorded: 0, refused: 0, unreadable: 1 },
      unreadable: [{ line: 7, reason: 'date', raw: '31/11/2026,Fecha imposible,-10.00' }],
    });
    expect(preview.sample[1]).toEqual({ line: 3, date: '2026-11-02', description: 'Supermercado Nacional', amountMinor: '650000', direction: 'out' });
    expect(await f.entries()).toBe(before);

    const batch = await f.start(FILE);
    expect(batch).toMatchObject({ status: 'completed', rowCount: 5, confirmedCount: 5, writtenCount: 5, alreadyRecordedCount: 0, progress: { done: 5, total: 5 }, unreadable: [{ line: 7, reason: 'date' }] });
    expect(await f.entries()).toBe(before + 5);
    expect(await f.balance(f.cash)).toBe('3219950');

    // AC-11.3: the same statement again — nothing written, each row reported as already present.
    expect((await f.preview(FILE)).preview.counts).toMatchObject({ new: 0, alreadyRecorded: 5 });
    const again = await f.start(FILE);
    expect(again).toMatchObject({ status: 'completed', rowCount: 5, confirmedCount: 0, writtenCount: 0, alreadyRecordedCount: 5 });
    expect(await f.entries()).toBe(before + 5);
  });

  it('AC-11.6: 5,000 rows are written in visible chunks, resume after an interruption, and the written count equals the confirmed count', async () => {
    const f = await files('luis@example.com');
    const lines = ['Fecha;Concepto;Débito;Crédito'];
    for (let i = 0; i < 5000; i++) {
      const day = String(1 + (i % 28)).padStart(2, '0');
      const month = String(1 + Math.floor(i / 28) % 10).padStart(2, '0');
      lines.push(i % 3 === 0 ? `${day}/${month}/2026;Depósito ${i};;${(1000 + i).toFixed(2)}` : `${day}/${month}/2026;Pago ${i};${(10 + i).toFixed(2)};`);
    }
    const csv = lines.join('\n');
    const { preview } = await f.preview(csv);
    expect(preview.counts).toMatchObject({ readable: 5000, new: 5000, unreadable: 0 });

    const first = await f.start(csv);
    expect(first).toMatchObject({ status: 'running', confirmedCount: 5000, progress: { done: 500, total: 5000 } });
    const second = await f.step(first.id);
    expect(second.progress.done).toBe(1000);
    // The person closes the page here. Later, the import is where it was, and carries on from there.
    const resumed = (await request('GET', `/v1/spaces/${f.id}/imports/${first.id}`, undefined, f.cookie)).json().batch;
    expect(resumed).toMatchObject({ status: 'running', progress: { done: 1000, total: 5000 } });
    let batch = resumed as Batch;
    let steps = 0;
    while (batch.status !== 'completed') {
      batch = await f.step(first.id);
      steps += 1;
    }
    expect(steps).toBe(8);
    expect(batch).toMatchObject({ status: 'completed', writtenCount: 5000, confirmedCount: 5000, alreadyRecordedCount: 0, progress: { done: 5000, total: 5000 } });
    // A finished import asked again changes nothing.
    expect((await f.step(first.id)).writtenCount).toBe(5000);
    // AC-11.3 at full size: the same 5,000-row file again is read as already present, row for row — and quickly.
    const started = Date.now();
    expect((await f.preview(csv)).preview.counts).toMatchObject({ new: 0, alreadyRecorded: 5000 });
    expect(Date.now() - started).toBeLessThan(15_000);
  }, 240_000);

  it('a file whose headers are not recognised is mapped by the person, column by column', async () => {
    const f = await files('rosa@example.com');
    const csv = ['Día\tNota\tValor RD$', '05/11/2026\tLuz Edesur\t-2300', '06/11/2026\tReembolso\t500'].join('\n');
    const unknown = (await f.preview(csv)).preview;
    expect(unknown).toMatchObject({ header: ['Día', 'Nota', 'Valor RD$'], mappingComplete: false, counts: { readable: 0 } });
    const mapped = (await f.preview(csv, { date: 0, description: 1, amount: 2 })).preview;
    expect(mapped.counts).toMatchObject({ readable: 2, new: 2 });
    expect((await request('POST', `/v1/spaces/${f.id}/imports/file/preview`, { moneyAccountId: f.cash, csv, mapping: { date: 0, description: 1, amount: 9 } }, f.cookie)).json().error.code).toBe('mapping_invalid');
    expect((await request('POST', `/v1/spaces/${f.id}/imports/file`, { moneyAccountId: f.cash, csv }, f.cookie, freshKey())).json().error.code).toBe('mapping_incomplete');
    expect((await f.start(csv, { date: 0, description: 1, amount: 2 })).writtenCount).toBe(2);
  });

  it('says which readable rows will not come in, and recognises what the notebook already brought in', async () => {
    const f = await files('vera@example.com');
    await request('POST', `/v1/spaces/${f.id}/imports/notebook`, { moneyAccountId: f.cash, rows: [{ date: '2026-11-03', description: 'Café', amountMinor: '5000', direction: 'out' }] }, f.cookie, freshKey());
    const csv = ['Fecha,Descripción,Monto', '03/11/2026,Café,-50.00', '20/11/2026,Todavía no,-10.00'].join('\n');
    const { preview } = await f.preview(csv);
    expect(preview.counts).toMatchObject({ readable: 2, new: 0, alreadyRecorded: 1, refused: 1 });
    expect(preview.refused).toEqual([{ line: 3, reason: 'date_in_future' }]);
    const batch = await f.start(csv);
    // The refused row was named before anything was written, and was not staged: nothing partial is hidden.
    expect(batch).toMatchObject({ status: 'completed', rowCount: 1, writtenCount: 0, alreadyRecordedCount: 1 });
  });
});
