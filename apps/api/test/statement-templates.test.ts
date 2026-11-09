import { eq, sql } from 'drizzle-orm';
import { importBatches } from '../src/db/schema';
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


const V2 = 'Fecha Posteo,Concepto,No. Referencia,Débito,Crédito,Balance';
const V2_FILE = [V2, '01/11/2026,Depósito nómina,REF-1,,40000.00,40000.00', '02/11/2026,Pago tarjeta,REF-2,5000.00,,35000.00', '03/11/2026,Supermercado,REF-3,1250.50,,33749.50'].join('\n');
const V1_FILE = ['Fecha,Descripción,Monto,Saldo', '01/11/2026,Depósito,20000.00,20000.00', '05/11/2026,Colmado,-300.00,19700.00'].join('\n');
const COOP_FILE = ['Fecha Transacción,Detalle,Retiros,Depósitos,Saldo', '04/11/2026,Aporte socio,,1500.00,1500.00'].join('\n');

async function statements(email = 'luisa@example.com') {
  const p = await space('personal', email);
  const cash = p.ids.cash!;
  const body = (csv: string, institution?: string, mapping?: Record<string, number>) => ({ moneyAccountId: cash, csv, fileName: 'estado.csv', ...(institution ? { institution } : {}), ...(mapping ? { mapping } : {}) });
  const preview = async (csv: string, institution?: string, mapping?: Record<string, number>) => {
    const res = await request('POST', `/v1/spaces/${p.id}/imports/file/preview`, body(csv, institution, mapping), p.cookie);
    if (res.statusCode !== 200) throw new Error(res.body);
    return res.json().preview;
  };
  const start = async (csv: string, institution?: string, mapping?: Record<string, number>) => {
    const res = await request('POST', `/v1/spaces/${p.id}/imports/file`, body(csv, institution, mapping), p.cookie, freshKey());
    if (res.statusCode !== 201) throw new Error(res.body);
    return res.json().batch;
  };
  const inspect = async (batchId: string) => (await request('GET', `/v1/spaces/${p.id}/imports/${batchId}`, undefined, p.cookie)).json().batch;
  return { ...p, cash, preview, start, inspect };
}

// The test clock reads 2026-11-14.
describe('US-117 statements from any institution, read by a versioned template or not at all', () => {
  it('FR-265: the registry lists each institution with every version of its file, newest first', async () => {
    const s = await statements();
    const res = await request('GET', `/v1/spaces/${s.id}/imports/templates`, undefined, s.cookie);
    expect(res.statusCode).toBe(200);
    const bank = res.json().institutions.find((i: { id: string }) => i.id === 'banco_prueba');
    expect(bank).toMatchObject({ name: 'Banco de Prueba', sample: true });
    expect(bank.versions.map((v: { templateVersion: string; status: string }) => [v.templateVersion, v.status])).toEqual([
      ['banco_prueba@2', 'current'],
      ['banco_prueba@1', 'previous'],
    ]);
    // Someone outside the space sees nothing of it.
    const other = await signedIn('fuera@example.com');
    expect((await request('GET', `/v1/spaces/${s.id}/imports/templates`, undefined, other)).statusCode).toBe(403);
  });

  it('FR-265, AC-26.4: a supported file is read by its template, and the import records the version and confidence', async () => {
    const s = await statements();
    const preview = await s.preview(V2_FILE, 'banco_prueba');
    expect(preview).toMatchObject({
      template: { institution: 'banco_prueba', name: 'Banco de Prueba', version: 2, status: 'current', templateVersion: 'banco_prueba@2' },
      fallback: null,
      confidence: 'template_full',
      manualOffered: false,
      mapping: { date: 0, description: 1, reference: 2, out: 3, in: 4, balance: 5 },
      counts: { readable: 3, new: 3, unreadable: 0 },
    });
    const batch = await s.start(V2_FILE, 'banco_prueba');
    expect(batch).toMatchObject({ source: 'statement', templateVersion: 'banco_prueba@2', parseConfidence: 'template_full', template: { institution: 'banco_prueba', version: 2 }, writtenCount: 3 });
    // AC-26.4: inspected later, the import still says what read it and how sure it was.
    expect(await s.inspect(batch.id)).toMatchObject({ templateVersion: 'banco_prueba@2', parseConfidence: 'template_full', template: { institution: 'banco_prueba', version: 2 } });
    const listed = (await request('GET', `/v1/spaces/${s.id}/imports`, undefined, s.cookie)).json().batches;
    expect(listed.find((b: { id: string }) => b.id === batch.id)).toMatchObject({ templateVersion: 'banco_prueba@2', parseConfidence: 'template_full' });

    // An older file from the same bank is read by the older version, which the registry keeps.
    expect(await s.preview(V1_FILE, 'banco_prueba')).toMatchObject({ template: { version: 1, status: 'previous', templateVersion: 'banco_prueba@1' }, confidence: 'template_full' });
    expect(await s.preview(COOP_FILE, 'cooperativa_prueba')).toMatchObject({ template: { templateVersion: 'cooperativa_prueba@1' }, counts: { readable: 1 } });
  });

  it('AC-26.2, FR-266: an unsupported institution is offered the fallback, with the reason, and still imports', async () => {
    const s = await statements();
    for (const institution of ['other', 'banco_inexistente']) {
      const preview = await s.preview(V1_FILE, institution);
      expect(preview).toMatchObject({ template: null, fallback: { reason: 'unsupported_institution', offers: ['csv', 'manual'] }, manualOffered: true, confidence: 'mapped' });
      // The CSV fallback still reads what it can by its headers, for the person to confirm.
      expect(preview.mapping).toMatchObject({ date: 0, description: 1, amount: 2 });
    }
    const batch = await s.start(V1_FILE, 'other');
    expect(batch).toMatchObject({ source: 'spreadsheet', templateVersion: 'spreadsheet-v1', parseConfidence: 'mapped', template: null, writtenCount: 2 });

    // A supported institution whose file matches none of its versions: said differently, and the same ways in.
    const odd = await s.preview(COOP_FILE, 'banco_prueba');
    expect(odd).toMatchObject({ template: null, fallback: { reason: 'format_not_recognised', offers: ['csv', 'manual'] }, manualOffered: true });
    // Without an institution, a file is the plain CSV import it always was — no fallback to explain.
    expect(await s.preview(V1_FILE)).toMatchObject({ template: null, fallback: null, confidence: 'mapped', manualOffered: false });
  });

  it('AC-26.3, FR-267: four unreadable lines are each named, manual entry is offered, and the confidence says so', async () => {
    const s = await statements();
    const file = [
      V2_FILE,
      '32/11/2026,Fecha imposible,REF-4,100.00,,0',
      '06/11/2026,Monto ilegible,REF-5,cien,,0',
      '07/11/2026,Fila corta',
      '08/11/2026,Sin monto,REF-6,,,0',
    ].join('\n');
    const preview = await s.preview(file, 'banco_prueba');
    expect(preview).toMatchObject({ template: { templateVersion: 'banco_prueba@2' }, confidence: 'template_partial', manualOffered: true, counts: { readable: 3, unreadable: 4 } });
    expect(preview.unreadable.map((u: { line: number; reason: string }) => [u.line, u.reason])).toEqual([
      [5, 'date'],
      [6, 'amount'],
      [7, 'columns'],
      [8, 'amount'],
    ]);
    expect(preview.unreadable[2].raw).toBe('07/11/2026,Fila corta');
    const batch = await s.start(file, 'banco_prueba');
    expect(batch).toMatchObject({ source: 'statement', parseConfidence: 'template_partial', writtenCount: 3, unreadable: [{ line: 5 }, { line: 6 }, { line: 7 }, { line: 8 }] });
  });

  it("a template's reading the person re-maps is the person's: recorded as mapped, not as the template's", async () => {
    const s = await statements();
    const { mapping } = await s.preview(V2_FILE, 'banco_prueba');
    // Same columns sent back: still the template.
    expect(await s.preview(V2_FILE, 'banco_prueba', mapping)).toMatchObject({ confidence: 'template_full' });
    const mine = { date: 0, description: 2, out: 3, in: 4 };
    expect(await s.preview(V2_FILE, 'banco_prueba', mine)).toMatchObject({ template: null, fallback: null, confidence: 'mapped' });
    expect(await s.start(V2_FILE, 'banco_prueba', mine)).toMatchObject({ source: 'spreadsheet', templateVersion: 'spreadsheet-v1', parseConfidence: 'mapped' });
  });

  it('FR-268: the database holds every import to a known confidence, and a statement only to a template’s', async () => {
    const s = await statements();
    const batch = await s.start(V2_FILE, 'banco_prueba');
    await expect(t.db.execute(sql`update import_batches set parse_confidence = 'mapped' where id = ${batch.id}`)).rejects.toThrow();
    await expect(t.db.execute(sql`update import_batches set parse_confidence = 'probably' where id = ${batch.id}`)).rejects.toThrow();
    const typed = await s.start(V1_FILE);
    await expect(t.db.execute(sql`update import_batches set parse_confidence = 'template_full' where id = ${typed.id}`)).rejects.toThrow();
    const [row] = await t.db.select().from(importBatches).where(eq(importBatches.id, batch.id));
    expect(row).toMatchObject({ source: 'statement', templateVersion: 'banco_prueba@2', parseConfidence: 'template_full' });
  });
});
