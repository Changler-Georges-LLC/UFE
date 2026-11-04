import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { allocate } from '../src/common/allocate';
import { documents, journalEntries, spendAttachments, spendLines, spends } from '../src/db/schema';
import { sniffType } from '../src/documents/document-types';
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
const freshKey = () => `spend-test-${++keys}-0000`;

function request(
  method: 'GET' | 'POST',
  url: string,
  payload?: unknown,
  cookie?: string,
  key?: string,
  headers: Record<string, string> = {},
) {
  return t.app.inject({
    method,
    url,
    ...(payload === undefined ? {} : { payload: payload as object }),
    headers: {
      ...(cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {}),
      ...(key ? { 'idempotency-key': key } : {}),
      ...headers,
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

async function setup(email = 'luisa@example.com') {
  const cookie = await signedIn(email);
  const space: string = (await request('GET', '/v1/auth/session', undefined, cookie)).json().activeSpaceId;
  const read = async () =>
    (await request('GET', `/v1/spaces/${space}/accounts`, undefined, cookie)).json().accounts as {
      id: string;
      templateKey: string;
      balanceMinor: string;
    }[];
  const ids = Object.fromEntries((await read()).map((a) => [a.templateKey, a.id]));
  const balances = async () => Object.fromEntries((await read()).map((a) => [a.templateKey, a.balanceMinor]));
  const spend = (body: Record<string, unknown>, key = freshKey()) =>
    request(
      'POST',
      `/v1/spaces/${space}/spending`,
      { spentOn: '2026-11-10', paymentAccountId: ids.bank, totalMinor: '100000', lines: [{ categoryAccountId: ids.food, weight: 1 }], ...body },
      cookie,
      key,
    );
  const upload = (spendId: string, bytes: Buffer, type: string, filename = 'recibo.png', who = cookie) =>
    t.app.inject({
      method: 'POST',
      url: `/v1/spaces/${space}/spending/${spendId}/receipts`,
      payload: bytes,
      headers: { cookie: `${SESSION_COOKIE}=${who}`, 'content-type': type, 'x-filename': encodeURIComponent(filename) },
    });
  return { cookie, space, ids, balances, spend, upload };
}

/** The smallest bytes each type is recognised by, padded so they are not empty. */
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('receipt-png-body')]);
const PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF');

describe('INV-14 allocation sums exactly', () => {
  it('a three-way split of RD$1,000 is 333.34 / 333.33 / 333.33', () => {
    expect(allocate(100000n, [1n, 1n, 1n])).toEqual([33334n, 33333n, 33333n]);
  });

  it('gives leftover units to the largest remainders, ties to the earlier line', () => {
    expect(allocate(10n, [1n, 1n, 1n])).toEqual([4n, 3n, 3n]);
    expect(allocate(100n, [3n, 3n, 1n])).toEqual([43n, 43n, 14n]);
    expect(allocate(5n, [1n, 2n])).toEqual([2n, 3n]);
    expect(allocate(0n, [1n, 1n])).toEqual([0n, 0n]);
  });

  it('for any total and shares, the parts sum to the total and each is within one unit of its exact share', () => {
    let seed = 20261114;
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    for (let run = 0; run < 2000; run++) {
      const total = BigInt(rand(10_000_000));
      const weights = Array.from({ length: 1 + rand(8) }, () => BigInt(1 + rand(1000)));
      const parts = allocate(total, weights);
      const sum = weights.reduce((s, w) => s + w, 0n);
      expect(parts.reduce((s, p) => s + p, 0n)).toBe(total);
      parts.forEach((p, i) => {
        const exactTimesSum = total * weights[i]!;
        // floor(exact) <= p <= floor(exact) + 1
        expect(p * sum <= exactTimesSum + sum).toBe(true);
        expect(p * sum >= exactTimesSum - sum).toBe(true);
      });
    }
  });
});

describe('US-020 a purchase with what it was for', () => {
  it('records the payee, the category and the account it was paid from, as one entry', async () => {
    const s = await setup();
    const res = await s.spend({ payee: 'Supermercado Nacional', totalMinor: '345050', note: 'Compra de la semana' });
    expect(res.statusCode).toBe(201);
    const spend = res.json().spend;
    expect(spend).toMatchObject({
      payee: 'Supermercado Nacional',
      spentOn: '2026-11-10',
      paymentAccountId: s.ids.bank,
      totalMinor: '345050',
      note: 'Compra de la semana',
      lines: [{ lineNo: 1, categoryAccountId: s.ids.food, amountMinor: '345050' }],
      receipts: [],
      reversalEntryId: null,
    });
    const b = await s.balances();
    expect(b.food).toBe('345050');
    expect(b.bank).toBe('-345050');
    const entry = (await request('GET', `/v1/spaces/${s.space}/entries/${spend.entryId}`, undefined, s.cookie)).json().entry;
    expect(entry.description).toBe('Gasto · Supermercado Nacional');
  });

  it('AC-04.3: RD$1,000 split three ways sums to exactly RD$1,000, no cent lost', async () => {
    const s = await setup();
    const spend = (
      await s.spend({
        payee: 'Plaza Lama',
        lines: [
          { categoryAccountId: s.ids.food, weight: 1 },
          { categoryAccountId: s.ids.housing, weight: 1 },
          { categoryAccountId: s.ids.education, weight: 1 },
        ],
      })
    ).json().spend;
    expect(spend.lines.map((l: { amountMinor: string }) => l.amountMinor)).toEqual(['33334', '33333', '33333']);
    const entry = (await request('GET', `/v1/spaces/${s.space}/entries/${spend.entryId}`, undefined, s.cookie)).json().entry;
    expect(entry.lines).toEqual([
      { lineNo: 1, accountId: s.ids.food, direction: 'debit', amountMinor: '33334' },
      { lineNo: 2, accountId: s.ids.housing, direction: 'debit', amountMinor: '33333' },
      { lineNo: 3, accountId: s.ids.education, direction: 'debit', amountMinor: '33333' },
      { lineNo: 4, accountId: s.ids.bank, direction: 'credit', amountMinor: '100000' },
    ]);
  });

  it('a split by shares follows the shares; a split by amounts keeps them as given', async () => {
    const s = await setup();
    const shares = (
      await s.spend({
        totalMinor: '250000',
        lines: [
          { categoryAccountId: s.ids.food, weight: 70 },
          { categoryAccountId: s.ids.health, weight: 30 },
        ],
      })
    ).json().spend;
    expect(shares.lines.map((l: { amountMinor: string }) => l.amountMinor)).toEqual(['175000', '75000']);
    const amounts = (
      await s.spend({
        totalMinor: '150000',
        lines: [
          { categoryAccountId: s.ids.food, amountMinor: '120000' },
          { categoryAccountId: s.ids.utilities, amountMinor: '30000' },
        ],
      })
    ).json().spend;
    expect(amounts.lines.map((l: { amountMinor: string }) => l.amountMinor)).toEqual(['120000', '30000']);
  });

  it('paid by credit card, it becomes money owed and leaves available money alone', async () => {
    const s = await setup();
    await s.spend({ paymentAccountId: s.ids.credit_card, totalMinor: '500000' });
    const b = await s.balances();
    expect(b.credit_card).toBe('500000');
    expect(b.food).toBe('500000');
    const money = (await request('GET', `/v1/spaces/${s.space}/available-money?horizon=now`, undefined, s.cookie)).json();
    expect(money.totalMinor).toBe('0');
  });

  it('works in a household with its own categories', async () => {
    const s = await setup();
    const casa = (await request('POST', '/v1/spaces', { kind: 'household', name: 'Casa' }, s.cookie)).json().space.id;
    const accounts = (await request('GET', `/v1/spaces/${casa}/accounts`, undefined, s.cookie)).json().accounts as {
      id: string;
      templateKey: string;
    }[];
    const id = (k: string) => accounts.find((a) => a.templateKey === k)!.id;
    const res = await request(
      'POST',
      `/v1/spaces/${casa}/spending`,
      {
        spentOn: '2026-11-10',
        paymentAccountId: id('household_bank'),
        totalMinor: '90000',
        lines: [
          { categoryAccountId: id('food'), weight: 2 },
          { categoryAccountId: id('dependents'), weight: 1 },
        ],
      },
      s.cookie,
      freshKey(),
    );
    expect(res.statusCode).toBe(201);
    expect(res.json().spend.lines.map((l: { amountMinor: string }) => l.amountMinor)).toEqual(['60000', '30000']);
  });
});

describe('a purchase that cannot be right is refused', () => {
  it('amounts that do not sum, a mix of amounts and shares, a line with neither', async () => {
    const s = await setup();
    const short = await s.spend({
      lines: [
        { categoryAccountId: s.ids.food, amountMinor: '60000' },
        { categoryAccountId: s.ids.health, amountMinor: '30000' },
      ],
    });
    expect(short.json().error).toMatchObject({ code: 'split_mismatch', details: { totalMinor: '100000', linesMinor: '90000' } });
    const mixed = await s.spend({
      lines: [
        { categoryAccountId: s.ids.food, amountMinor: '60000' },
        { categoryAccountId: s.ids.health, weight: 1 },
      ],
    });
    expect(mixed.json().error.code).toBe('split_mode_mixed');
    const neither = await s.spend({ lines: [{ categoryAccountId: s.ids.food }] });
    expect(neither.json().error.code).toBe('split_mode_mixed');
    expect(await t.db.select().from(spends)).toHaveLength(0);
    expect(await t.db.select().from(journalEntries)).toHaveLength(0);
  });

  it('income as a category, an expense as the payer, the same category twice, a group', async () => {
    const s = await setup();
    expect((await s.spend({ lines: [{ categoryAccountId: s.ids.salary, weight: 1 }] })).json().error.code).toBe('account_not_expense');
    expect((await s.spend({ paymentAccountId: s.ids.food })).json().error.code).toBe('account_not_money');
    const twice = await s.spend({
      lines: [
        { categoryAccountId: s.ids.food, weight: 1 },
        { categoryAccountId: s.ids.food, weight: 1 },
      ],
    });
    expect(twice.json().error.code).toBe('duplicate_category');
    expect((await s.spend({ lines: [{ categoryAccountId: s.ids.group_expense, weight: 1 }] })).json().error.code).toBe(
      'account_not_postable',
    );
    for (const bad of [{ totalMinor: '0' }, { lines: [] }, { spentOn: 'ayer' }, { payee: '  ' }, { lines: [{ categoryAccountId: s.ids.food, weight: 0 }] }]) {
      const res = await s.spend(bad);
      expect(res.statusCode, JSON.stringify(bad)).toBe(400);
      expect(res.json().error.code).toBe('validation_failed');
    }
  });

  it('replays the same key and body; refuses the key with another body; outsiders see nothing', async () => {
    const s = await setup();
    const key = freshKey();
    const a = (await s.spend({}, key)).json().spend;
    const b = await s.spend({}, key);
    expect(b.statusCode).toBe(201);
    expect(b.json().spend).toEqual(a);
    expect((await s.spend({ totalMinor: '200000' }, key)).json().error.code).toBe('idempotency_key_reused');
    expect(await t.db.select().from(spends)).toHaveLength(1);
    const outsider = await signedIn('pedro@example.com');
    expect((await request('GET', `/v1/spaces/${s.space}/spending`, undefined, outsider)).statusCode).toBe(403);
    expect((await request('GET', `/v1/spaces/${s.space}/spending/${a.id}`, undefined, outsider)).statusCode).toBe(403);
  });
});

describe('what a month was for', () => {
  it('adds up each category, largest first, and leaves reversed purchases out', async () => {
    const s = await setup();
    await s.spend({ totalMinor: '300000' });
    await s.spend({
      totalMinor: '100000',
      lines: [
        { categoryAccountId: s.ids.food, weight: 1 },
        { categoryAccountId: s.ids.transport, weight: 1 },
      ],
    });
    const wrong = (await s.spend({ totalMinor: '999900', lines: [{ categoryAccountId: s.ids.housing, weight: 1 }] })).json().spend;
    await request('POST', `/v1/spaces/${s.space}/entries/${wrong.entryId}/reversal`, { reason: 'duplicate' }, s.cookie, freshKey());
    await s.spend({ spentOn: '2026-10-31', totalMinor: '77700' });
    const month = (await request('GET', `/v1/spaces/${s.space}/spending/by-category?month=2026-11`, undefined, s.cookie)).json();
    expect(month).toEqual({
      month: '2026-11',
      totalMinor: '400000',
      categories: [
        { categoryAccountId: s.ids.food, amountMinor: '350000', spentMinor: '350000', refundedMinor: '0', count: 2 },
        { categoryAccountId: s.ids.transport, amountMinor: '50000', spentMinor: '50000', refundedMinor: '0', count: 1 },
      ],
    });
    // Without a month, it is the current one (the test clock reads November 2026).
    expect((await request('GET', `/v1/spaces/${s.space}/spending/by-category`, undefined, s.cookie)).json().month).toBe('2026-11');
    expect((await request('GET', `/v1/spaces/${s.space}/spending/by-category?month=2026-13`, undefined, s.cookie)).statusCode).toBe(400);
    const list = (await request('GET', `/v1/spaces/${s.space}/spending`, undefined, s.cookie)).json().spending;
    expect(list.find((x: { id: string }) => x.id === wrong.id).reversalEntryId).toBeTruthy();
  });
});

describe('a receipt where the number is', () => {
  it('attaches a photo; the same file again is one document; it is served back as it was', async () => {
    const s = await setup();
    const spend = (await s.spend({ payee: 'Farmacia Carol' })).json().spend;
    const res = await s.upload(spend.id, PNG, 'image/png', 'Recibo farmacia.png');
    expect(res.statusCode).toBe(201);
    const receipts = res.json().spend.receipts;
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({ filename: 'Recibo farmacia.png', contentType: 'image/png', sizeBytes: PNG.length });
    expect(receipts[0].sha256).toMatch(/^[0-9a-f]{64}$/);

    const again = await s.upload(spend.id, PNG, 'image/png', 'otra vez.png');
    expect(again.json().spend.receipts).toHaveLength(1);
    const other = (await s.spend({})).json().spend;
    const shared = (await s.upload(other.id, PNG, 'image/png')).json().spend.receipts[0];
    expect(shared.id).toBe(receipts[0].id);
    expect(await t.db.select().from(documents)).toHaveLength(1);
    expect(await t.db.select().from(spendAttachments)).toHaveLength(2);

    const file = await request('GET', `/v1/spaces/${s.space}/documents/${receipts[0].id}`, undefined, s.cookie);
    expect(file.statusCode).toBe(200);
    expect(file.headers['content-type']).toBe('image/png');
    expect(file.headers['x-content-type-options']).toBe('nosniff');
    expect(file.headers['content-disposition']).toBe(`inline; filename*=UTF-8''${encodeURIComponent('Recibo farmacia.png')}`);
    expect(file.rawPayload.equals(PNG)).toBe(true);
  });

  it('a PDF is a receipt too; a path in the name is dropped', async () => {
    const s = await setup();
    const spend = (await s.spend({})).json().spend;
    const res = await s.upload(spend.id, PDF, 'application/pdf', '../../etc/factura.pdf');
    expect(res.json().spend.receipts[0]).toMatchObject({ filename: 'factura.pdf', contentType: 'application/pdf' });
  });

  it('the bytes decide the type: a mislabelled or unknown file is refused', async () => {
    const s = await setup();
    const spend = (await s.spend({})).json().spend;
    const lie = await s.upload(spend.id, PNG, 'image/jpeg');
    expect(lie.statusCode).toBe(415);
    expect(lie.json().error.code).toBe('unsupported_type');
    const html = await s.upload(spend.id, Buffer.from('<html><script>alert(1)</script></html>'), 'image/png');
    expect(html.json().error.code).toBe('unsupported_type');
    const svg = await s.upload(spend.id, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'image/svg+xml');
    expect(svg.statusCode).toBe(415);
    expect(svg.json().error.code).toBe('unsupported_type');
    expect(await t.db.select().from(documents)).toHaveLength(0);
  });

  it('a file over 5 MB is refused before it is stored', async () => {
    const s = await setup();
    const spend = (await s.spend({})).json().spend;
    const big = Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]);
    const res = await s.upload(spend.id, big, 'image/png');
    expect(res.statusCode).toBe(413);
    expect(res.json().error.code).toBe('too_large');
    expect(await t.db.select().from(documents)).toHaveLength(0);
  });

  it('only members see a receipt; a document of another space looks like none', async () => {
    const s = await setup();
    const spend = (await s.spend({})).json().spend;
    const doc = (await s.upload(spend.id, PNG, 'image/png')).json().spend.receipts[0];
    const outsider = await signedIn('pedro@example.com');
    expect((await request('GET', `/v1/spaces/${s.space}/documents/${doc.id}`, undefined, outsider)).statusCode).toBe(403);
    expect((await s.upload(spend.id, PDF, 'application/pdf', 'x.pdf', outsider)).statusCode).toBe(403);
    const other = await setup('pedro2@example.com');
    expect((await request('GET', `/v1/spaces/${other.space}/documents/${doc.id}`, undefined, other.cookie)).statusCode).toBe(404);
  });

  it('recognises each allowed type by its first bytes, and nothing else', () => {
    expect(sniffType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(sniffType(PNG)).toBe('image/png');
    expect(sniffType(Buffer.from('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp');
    expect(sniffType(Buffer.from('\0\0\0\x18ftypheic'))).toBe('image/heic');
    expect(sniffType(PDF)).toBe('application/pdf');
    expect(sniffType(Buffer.from('GIF89a'))).toBeNull();
    expect(sniffType(Buffer.alloc(0))).toBeNull();
  });
});

describe('the database keeps purchases and documents as they were', () => {
  it('refuses lines that do not sum to the total, at commit', async () => {
    const s = await setup();
    const spend = (await s.spend({})).json().spend;
    const [row] = await t.db.select().from(spends).where(eq(spends.id, spend.id));
    const [entry] = await t.db.select().from(journalEntries).where(eq(journalEntries.id, row!.entryId));
    const code = (e: { code?: string; cause?: { code?: string } }) => e.cause?.code ?? e.code;
    const err = await t.db
      .transaction(async (tx) => {
        const { id: _entryId, ...entryCopy } = entry!;
        const [e2] = await tx.insert(journalEntries).values({ ...entryCopy, idempotencyKey: 'copy-0000' }).returning();
        await tx.execute(
          sql`insert into journal_lines (entry_id, line_no, account_id, direction, amount_minor)
              select ${e2!.id}, line_no, account_id, direction, amount_minor from journal_lines where entry_id = ${row!.entryId}`,
        );
        const { id: _spendId, ...spendCopy } = row!;
        const [copy] = await tx.insert(spends).values({ ...spendCopy, idempotencyKey: 'copy-0001', entryId: e2!.id }).returning();
        await tx.insert(spendLines).values({ spendId: copy!.id, lineNo: 1, categoryAccountId: s.ids.food!, amountMinor: 99999n });
      })
      .then(() => null, code);
    expect(err).toBe('UF009');
    expect(await t.db.select().from(spends)).toHaveLength(1);
  });

  it('a purchase, its lines, a document and an attachment cannot be changed', async () => {
    const s = await setup();
    const spend = (await s.spend({})).json().spend;
    await s.upload(spend.id, PNG, 'image/png');
    const code = (e: { code?: string; cause?: { code?: string } }) => e.cause?.code ?? e.code;
    expect(await t.db.update(spends).set({ payee: 'x' }).then(() => null, code)).toBe('UF002');
    expect(await t.db.update(spendLines).set({ amountMinor: 1n }).then(() => null, code)).toBe('UF002');
    expect(await t.db.update(documents).set({ filename: 'x' }).then(() => null, code)).toBe('UF002');
    expect(await t.db.delete(spendAttachments).then(() => null, code)).toBe('UF002');
  });
});
