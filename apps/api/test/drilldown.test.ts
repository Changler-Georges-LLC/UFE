import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { minorToDecimal, safeText } from '../src/ledger/csv';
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

function request(method: 'GET' | 'POST', url: string, payload?: unknown, cookie?: string, key?: string) {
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

type Acc = { id: string; templateKey: string; balanceMinor: string; isGroup: boolean };

async function setup(email = 'maria@example.com') {
  const cookie = await signedIn(email);
  const space: string = (await request('GET', '/v1/auth/session', undefined, cookie)).json().activeSpaceId;
  const chart = async (): Promise<Record<string, Acc>> =>
    Object.fromEntries(
      ((await request('GET', `/v1/spaces/${space}/accounts`, undefined, cookie)).json().accounts as Acc[]).map((a) => [
        a.templateKey,
        a,
      ]),
    );
  const ids = Object.fromEntries(Object.entries(await chart()).map(([k, a]) => [k, a.id]));
  const move = async (from: string, to: string, amountMinor: string, description: string, date: string) => {
    const res = await request(
      'POST',
      `/v1/spaces/${space}/entries`,
      {
        date,
        description,
        lines: [
          { accountId: ids[to], direction: 'debit', amountMinor },
          { accountId: ids[from], direction: 'credit', amountMinor },
        ],
      },
      cookie,
      `drill-${++keys}-0000`,
    );
    if (res.statusCode !== 201) throw new Error(res.body);
    return res.json().entry.id as string;
  };
  const drill = (accountKey: string, query = '') =>
    request('GET', `/v1/spaces/${space}/accounts/${ids[accountKey]}/lines${query}`, undefined, cookie);
  return { cookie, space, ids, chart, move, drill };
}

describe('US-012 see the entries behind any figure', () => {
  it('AC-02.5: the balance equals the sum of its lines, and the drill-down is exactly that set', async () => {
    const s = await setup();
    await s.move('salary', 'bank', '7900000', 'Salario', '2026-11-01');
    await s.move('bank', 'food', '125050', 'Supermercado', '2026-11-03');
    await s.move('bank', 'transport', '30000', 'Guagua', '2026-11-04');
    await s.move('cash', 'food', '8000', 'Frutería', '2026-11-05');

    const chart = await s.chart();
    for (const key of ['bank', 'food', 'salary', 'cash', 'transport', 'housing']) {
      const res = await s.drill(key);
      expect(res.statusCode).toBe(200);
      const d = res.json();
      expect(d.balanceMinor, key).toBe(chart[key]!.balanceMinor);
      const sum = d.lines.reduce((acc: bigint, l: { effectMinor: string }) => acc + BigInt(l.effectMinor), 0n);
      expect(sum.toString(), key).toBe(d.balanceMinor);
      expect(d.totalLines, key).toBe(d.lines.length);
    }
    expect((await s.drill('bank')).json().balanceMinor).toBe('7744950');
  });

  it('lists newest first with a running balance on the account’s own side', async () => {
    const s = await setup();
    await s.move('salary', 'bank', '7900000', 'Salario', '2026-11-01');
    await s.move('bank', 'food', '125050', 'Supermercado', '2026-11-03');

    const d = (await s.drill('bank')).json();

    expect(d.account).toMatchObject({ templateKey: 'bank', type: 'asset' });
    expect(d.currency).toBe('DOP');
    expect(d.lines.map((l: { description: string; effectMinor: string; runningBalanceMinor: string }) => [
      l.description,
      l.effectMinor,
      l.runningBalanceMinor,
    ])).toEqual([
      ['Supermercado', '-125050', '7774950'],
      ['Salario', '7900000', '7900000'],
    ]);
  });

  it('an income account grows with credits, so its lines read positive', async () => {
    const s = await setup();
    await s.move('salary', 'bank', '7900000', 'Salario', '2026-11-01');
    const d = (await s.drill('salary')).json();
    expect(d.balanceMinor).toBe('7900000');
    expect(d.lines[0]).toMatchObject({ direction: 'credit', effectMinor: '7900000', runningBalanceMinor: '7900000' });
  });

  it('a reversal shows in the drill-down, and the pair nets to zero', async () => {
    const s = await setup();
    const id = await s.move('bank', 'food', '125050', 'Supermercado', '2026-11-03');
    await request('POST', `/v1/spaces/${s.space}/entries/${id}/reversal`, { reason: 'duplicate' }, s.cookie, 'drill-rev-0001');

    const d = (await s.drill('food')).json();

    expect(d.balanceMinor).toBe('0');
    expect(d.lines).toHaveLength(2);
    expect(d.lines.find((l: { entryId: string }) => l.entryId === id)).toMatchObject({ reversedByEntryId: expect.any(String) });
    expect(d.lines.find((l: { entryId: string }) => l.entryId !== id)).toMatchObject({
      reversesEntryId: id,
      reversalReason: 'duplicate',
    });
  });

  it('a group’s figure is the sum of its accounts, and drills into all of them', async () => {
    const s = await setup();
    await s.move('bank', 'food', '125050', 'Supermercado', '2026-11-03');
    await s.move('bank', 'transport', '30000', 'Guagua', '2026-11-04');

    const chart = await s.chart();
    const d = (await s.drill('group_expense')).json();

    expect(chart.group_expense!.balanceMinor).toBe('155050');
    expect(d.balanceMinor).toBe('155050');
    expect(d.lines.map((l: { description: string }) => l.description)).toEqual(['Guagua', 'Supermercado']);
  });

  it('pages without skipping or repeating a line, in either order', async () => {
    const s = await setup();
    for (let i = 1; i <= 7; i++) await s.move('bank', 'food', String(i * 100), `Compra ${i}`, `2026-11-0${i}`);

    for (const order of ['newest', 'oldest']) {
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const query: string = `?limit=3&order=${order}${cursor ? `&cursor=${cursor}` : ''}`;
        const page = (await s.drill('food', query)).json();
        seen.push(...page.lines.map((l: { description: string }) => l.description));
        cursor = page.nextCursor;
      } while (cursor);
      const expected = Array.from({ length: 7 }, (_, i) => `Compra ${i + 1}`);
      expect(seen).toEqual(order === 'newest' ? expected.reverse() : expected);
    }
  });

  it('two lines on the same day keep the order they were posted in', async () => {
    const s = await setup();
    await s.move('salary', 'bank', '1000', 'Primero', '2026-11-05');
    t.clock.advance(1000);
    await s.move('bank', 'food', '400', 'Segundo', '2026-11-05');
    const d = (await s.drill('bank', '?order=oldest')).json();
    expect(d.lines.map((l: { description: string; runningBalanceMinor: string }) => [l.description, l.runningBalanceMinor])).toEqual([
      ['Primero', '1000'],
      ['Segundo', '600'],
    ]);
  });

  it('refuses a broken cursor', async () => {
    const s = await setup();
    const res = await s.drill('bank', '?cursor=bm90LWEtY3Vyc29y');
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('invalid_cursor');
  });

  it('an account of another space is not found, and an outsider is refused', async () => {
    const s = await setup();
    const other = await setup('luis@example.com');
    const theirs = await request('GET', `/v1/spaces/${s.space}/accounts/${other.ids.bank}/lines`, undefined, s.cookie);
    expect(theirs.statusCode).toBe(404);
    expect(theirs.json().error.code).toBe('account_not_found');
    const outsider = await request('GET', `/v1/spaces/${s.space}/accounts/${s.ids.bank}/lines`, undefined, other.cookie);
    expect(outsider.statusCode).toBe(403);
  });
});

describe('FR-023 the drill-down is exportable', () => {
  it('downloads the same lines as CSV, oldest first, with exact amounts and running balance', async () => {
    const s = await setup();
    await s.move('salary', 'bank', '7900000', 'Salario', '2026-11-01');
    await s.move('bank', 'food', '125050', 'Supermercado, comida', '2026-11-03');

    const res = await request('GET', `/v1/spaces/${s.space}/accounts/${s.ids.bank}/lines.csv`, undefined, s.cookie);

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/csv/);
    expect(res.headers['content-disposition']).toMatch(/attachment; filename="cuenta-1200\.csv"/);
    const lines = res.body.replace(/^﻿/, '').trim().split('\r\n');
    expect(lines[0]).toBe('Fecha,Descripción,Asiento,Línea,Débito,Crédito,Saldo,Moneda,Reverso de,Reversado por');
    expect(lines[1]).toMatch(/^2026-11-01,Salario,[0-9a-f-]{36},1,79000\.00,,79000\.00,DOP,,$/);
    expect(lines[2]).toMatch(/^2026-11-03,"Supermercado, comida",[0-9a-f-]{36},2,,1250\.50,77749\.50,DOP,,$/);
    expect(lines).toHaveLength(3);
  });

  it('headers follow the requested language', async () => {
    const s = await setup();
    const res = await request('GET', `/v1/spaces/${s.space}/accounts/${s.ids.bank}/lines.csv?lang=en`, undefined, s.cookie);
    expect(res.body.replace(/^﻿/, '').split('\r\n')[0]).toBe(
      'Date,Description,Entry,Line,Debit,Credit,Balance,Currency,Reverses,Reversed by',
    );
  });

  it('a description cannot turn into a spreadsheet formula', async () => {
    const s = await setup();
    await s.move('bank', 'food', '100', '=HYPERLINK("http://evil.example","x")', '2026-11-01');
    const res = await request('GET', `/v1/spaces/${s.space}/accounts/${s.ids.food}/lines.csv`, undefined, s.cookie);
    const row = res.body.split('\r\n')[1]!;
    expect(row).toContain(`"'=HYPERLINK(""http://evil.example"",""x"")"`);
  });

  it('is refused to anyone outside the space', async () => {
    const s = await setup();
    const other = await setup('luis@example.com');
    const res = await request('GET', `/v1/spaces/${s.space}/accounts/${s.ids.bank}/lines.csv`, undefined, other.cookie);
    expect(res.statusCode).toBe(403);
  });

  it('formats minor units exactly and neutralises formulas', () => {
    expect(minorToDecimal('125050')).toBe('1250.50');
    expect(minorToDecimal('-5')).toBe('-0.05');
    expect(minorToDecimal('9007199254740993')).toBe('90071992547409.93');
    expect(safeText('=1+1')).toBe("'=1+1");
    expect(safeText('-200')).toBe("'-200");
    expect(safeText('Colmado')).toBe('Colmado');
  });
});
