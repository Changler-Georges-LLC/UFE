import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { journalEntries, journalLines, memberships, users } from '../src/db/schema';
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
const freshKey = () => `reversal-test-${++keys}-0000`;

function request(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  payload?: unknown,
  cookie?: string,
  key?: string,
) {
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

interface Setup {
  cookie: string;
  space: string;
  ids: Record<string, string>;
  balances: () => Promise<Record<string, string>>;
}

async function setup(email = 'maria@example.com'): Promise<Setup> {
  const cookie = await signedIn(email);
  const space = (await request('GET', '/v1/auth/session', undefined, cookie)).json().activeSpaceId;
  const read = async () =>
    (await request('GET', `/v1/spaces/${space}/accounts`, undefined, cookie)).json().accounts as {
      id: string;
      templateKey: string;
      balanceMinor: string;
    }[];
  const list = await read();
  const ids = Object.fromEntries(list.map((a) => [a.templateKey, a.id]));
  const balances = async () => Object.fromEntries((await read()).map((a) => [a.templateKey, a.balanceMinor]));
  return { cookie, space, ids, balances };
}

async function postMovement(s: Setup, from: string, to: string, amountMinor: string, date = '2026-11-10') {
  const res = await request(
    'POST',
    `/v1/spaces/${s.space}/entries`,
    {
      date,
      description: 'Supermercado Nacional',
      lines: [
        { accountId: s.ids[to], direction: 'debit', amountMinor },
        { accountId: s.ids[from], direction: 'credit', amountMinor },
      ],
    },
    s.cookie,
    freshKey(),
  );
  if (res.statusCode !== 201) throw new Error(res.body);
  return res.json().entry.id as string;
}

const reverse = (s: Setup, entryId: string, body: unknown, key = freshKey(), cookie = s.cookie, space = s.space) =>
  request('POST', `/v1/spaces/${space}/entries/${entryId}/reversal`, body, cookie, key);

describe('US-011 reverse an entry with a reason', () => {
  it('AC-02.3: a new entry exists, the original is unchanged, and the net effect is zero', async () => {
    const s = await setup();
    const id = await postMovement(s, 'bank', 'food', '125050');
    const before = await s.balances();
    const [originalBefore] = await t.pg.query(`select * from journal_entries where id = $1`, [id]).then((r) => r.rows);
    const linesBefore = await t.pg.query(`select * from journal_lines where entry_id = $1 order by line_no`, [id]).then((r) => r.rows);

    const res = await reverse(s, id, { reason: 'wrong_amount', note: 'Eran 1,205.50' });

    expect(res.statusCode).toBe(201);
    const reversal = res.json().entry;
    expect(reversal).toMatchObject({
      reversesEntryId: id,
      reversalReason: 'wrong_amount',
      reversalNote: 'Eran 1,205.50',
      source: 'correction',
      description: 'Supermercado Nacional',
      date: '2026-11-14',
      lines: [
        { lineNo: 1, accountId: s.ids.food, direction: 'credit', amountMinor: '125050' },
        { lineNo: 2, accountId: s.ids.bank, direction: 'debit', amountMinor: '125050' },
      ],
    });
    expect(reversal.id).not.toBe(id);

    // The original row and its lines are byte-identical.
    const [originalAfter] = await t.pg.query(`select * from journal_entries where id = $1`, [id]).then((r) => r.rows);
    const linesAfter = await t.pg.query(`select * from journal_lines where entry_id = $1 order by line_no`, [id]).then((r) => r.rows);
    expect(originalAfter).toEqual(originalBefore);
    expect(linesAfter).toEqual(linesBefore);

    // Both stay in the record, and together they net to zero.
    const after = await s.balances();
    expect(before.food).toBe('125050');
    expect(after.food).toBe('0');
    expect(after.bank).toBe('0');
    expect(await t.db.select().from(journalEntries)).toHaveLength(2);
  });

  it('the original now says it was reversed, and by which entry', async () => {
    const s = await setup();
    const id = await postMovement(s, 'bank', 'food', '5000');
    const reversalId = (await reverse(s, id, { reason: 'duplicate' })).json().entry.id;

    const original = (await request('GET', `/v1/spaces/${s.space}/entries/${id}`, undefined, s.cookie)).json().entry;
    const list = (await request('GET', `/v1/spaces/${s.space}/entries`, undefined, s.cookie)).json().entries;

    expect(original).toMatchObject({ reversedByEntryId: reversalId, reversesEntryId: null });
    expect(list.find((e: { id: string }) => e.id === reversalId)).toMatchObject({ reversesEntryId: id });
  });

  it('a split entry is mirrored line for line', async () => {
    const s = await setup();
    const res = await request(
      'POST',
      `/v1/spaces/${s.space}/entries`,
      {
        date: '2026-11-10',
        description: 'Compra dividida',
        lines: [
          { accountId: s.ids.food, direction: 'debit', amountMinor: '324000' },
          { accountId: s.ids.other_expense, direction: 'debit', amountMinor: '162000' },
          { accountId: s.ids.bank, direction: 'credit', amountMinor: '486000' },
        ],
      },
      s.cookie,
      freshKey(),
    );

    const reversal = (await reverse(s, res.json().entry.id, { reason: 'wrong_account' })).json().entry;

    expect(reversal.lines.map((l: { direction: string; amountMinor: string }) => [l.direction, l.amountMinor])).toEqual([
      ['credit', '324000'],
      ['credit', '162000'],
      ['debit', '486000'],
    ]);
    expect(Object.values(await s.balances()).every((b) => b === '0')).toBe(true);
  });

  it('a reason is required, from the known list', async () => {
    const s = await setup();
    const id = await postMovement(s, 'bank', 'food', '5000');
    for (const body of [{}, { reason: 'porque si' }, { reason: 'other', note: '' }]) {
      const res = await reverse(s, id, body);
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe('validation_failed');
    }
    expect(await t.db.select().from(journalEntries)).toHaveLength(1);
  });

  it('an entry is reversed only once', async () => {
    const s = await setup();
    const id = await postMovement(s, 'bank', 'food', '5000');
    const first = (await reverse(s, id, { reason: 'duplicate' })).json().entry.id;

    const again = await reverse(s, id, { reason: 'duplicate' });

    expect(again.statusCode).toBe(409);
    expect(again.json().error).toMatchObject({ code: 'entry_already_reversed', details: { reversalEntryId: first } });
  });

  it('a reversal cannot itself be reversed', async () => {
    const s = await setup();
    const id = await postMovement(s, 'bank', 'food', '5000');
    const reversalId = (await reverse(s, id, { reason: 'duplicate' })).json().entry.id;
    const res = await reverse(s, reversalId, { reason: 'other' });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('cannot_reverse_reversal');
  });

  it('a reversal cannot be dated before the entry it reverses', async () => {
    const s = await setup();
    const id = await postMovement(s, 'bank', 'food', '5000', '2026-11-10');
    const res = await reverse(s, id, { reason: 'wrong_date', date: '2026-11-09' });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('reversal_before_original');
    expect((await reverse(s, id, { reason: 'wrong_date', date: '2026-11-10' })).statusCode).toBe(201);
  });

  it('is idempotent: the same key and body return the same reversal, even on another day', async () => {
    const s = await setup();
    const id = await postMovement(s, 'bank', 'food', '5000');
    const first = await reverse(s, id, { reason: 'duplicate' }, 'reverse-once-0001');
    t.clock.advance(DAY);

    const replay = await reverse(s, id, { reason: 'duplicate' }, 'reverse-once-0001');

    expect(replay.statusCode).toBe(first.statusCode);
    expect(replay.json()).toEqual(first.json());
    expect(await t.db.select().from(journalEntries)).toHaveLength(2);
  });

  it('an entry of another space is not found, and an outsider is refused', async () => {
    const s = await setup();
    const other = await setup('luis@example.com');
    const theirs = await postMovement(other, 'bank', 'food', '5000');
    const mine = await postMovement(s, 'bank', 'food', '5000');

    const crossSpace = await reverse(s, theirs, { reason: 'other' });
    expect(crossSpace.statusCode).toBe(404);
    expect(crossSpace.json().error.code).toBe('entry_not_found');

    const outsider = await reverse(s, mine, { reason: 'other' }, freshKey(), other.cookie);
    expect(outsider.statusCode).toBe(403);
  });

  it.each([
    ['contributor', 201],
    ['viewer', 403],
    ['professional', 403],
  ] as const)('a %s may reverse: %s', async (role, status) => {
    const owner = await setup();
    const colmado = (await request('POST', '/v1/spaces', { kind: 'business', name: 'Colmado' }, owner.cookie)).json().space.id;
    const accounts = (await request('GET', `/v1/spaces/${colmado}/accounts`, undefined, owner.cookie)).json().accounts;
    const acc = (key: string) => accounts.find((a: { templateKey: string }) => a.templateKey === key).id;
    const entry = await request(
      'POST',
      `/v1/spaces/${colmado}/entries`,
      {
        date: '2026-11-10',
        description: 'Alquiler',
        lines: [
          { accountId: acc('rent'), direction: 'debit', amountMinor: '2000000' },
          { accountId: acc('bank'), direction: 'credit', amountMinor: '2000000' },
        ],
      },
      owner.cookie,
      freshKey(),
    );
    const luis = await signedIn('luis@example.com');
    const [user] = await t.db.select().from(users).where(eq(users.email, 'luis@example.com'));
    await t.db.insert(memberships).values({ spaceId: colmado, userId: user!.id, role });

    const res = await reverse(owner, entry.json().entry.id, { reason: 'other' }, freshKey(), luis, colmado);

    expect(res.statusCode).toBe(status);
  });
});

describe('AC-02.2 no update or delete path, at any layer', () => {
  it('the API has no route to change or delete an entry', async () => {
    const s = await setup();
    const id = await postMovement(s, 'bank', 'food', '5000');
    for (const method of ['PUT', 'PATCH', 'DELETE'] as const) {
      const res = await request(method, `/v1/spaces/${s.space}/entries/${id}`, { description: 'x' }, s.cookie);
      expect(res.statusCode, method).toBe(404);
    }
    const [entry] = await t.db.select().from(journalEntries);
    expect(entry?.description).toBe('Supermercado Nacional');
  });

  it('the data layer refuses, and the refusal names who tried', async () => {
    const s = await setup();
    await postMovement(s, 'bank', 'food', '5000');
    const err = await t.db
      .update(journalEntries)
      .set({ description: 'x' })
      .then(
        () => null,
        (e: { cause?: { code?: string; message?: string } }) => e.cause,
      );
    expect(err?.code).toBe('UF002');
    expect(err?.message).toMatch(/attempted by role \S+, application \S+/);
  });
});

describe('the database guards reversals itself (FR-017)', () => {
  async function directReversal(s: Setup, original: string, mutate: (lines: { accountId: string; direction: 'debit' | 'credit'; amountMinor: bigint }[]) => void, extra: Record<string, unknown> = {}) {
    const [user] = await t.db.select().from(users);
    const originalLines = await t.db.select().from(journalLines).where(eq(journalLines.entryId, original));
    const lines = originalLines.map((l) => ({
      accountId: l.accountId,
      direction: (l.direction === 'debit' ? 'credit' : 'debit') as 'debit' | 'credit',
      amountMinor: l.amountMinor,
    }));
    mutate(lines);
    return t.db.transaction(async (tx) => {
      const [e] = await tx
        .insert(journalEntries)
        .values({
          spaceId: s.space,
          entryDate: '2026-11-14',
          description: 'Directo',
          currency: 'DOP',
          source: 'correction',
          idempotencyKey: `direct-${++keys}`,
          requestHash: 'x',
          actorUserId: user!.id,
          reversesEntryId: original,
          reversalReason: 'other',
          ...extra,
        })
        .returning();
      await tx.insert(journalLines).values(lines.map((l, i) => ({ ...l, entryId: e!.id, lineNo: i + 1 })));
    });
  }

  const codeOf = (p: Promise<unknown>) =>
    p.then(
      () => null,
      (e: { cause?: { code?: string }; code?: string }) => e.cause?.code ?? e.code,
    );

  it('a reversal that does not mirror its original is refused at commit', async () => {
    const s = await setup();
    const id = await postMovement(s, 'bank', 'food', '5000');
    const code = await codeOf(
      directReversal(s, id, (lines) => {
        lines[0]!.amountMinor = 4000n;
        lines[1]!.amountMinor = 4000n;
      }),
    );
    expect(code).toBe('UF006');
  });

  it('a reversal without a reason is refused', async () => {
    const s = await setup();
    const id = await postMovement(s, 'bank', 'food', '5000');
    expect(await codeOf(directReversal(s, id, () => {}, { reversalReason: null }))).toBe('23514');
  });

  it('a second reversal of the same entry is refused', async () => {
    const s = await setup();
    const id = await postMovement(s, 'bank', 'food', '5000');
    await directReversal(s, id, () => {});
    expect(await codeOf(directReversal(s, id, () => {}))).toBe('23505');
  });

  it('the books still balance after any mix of entries and reversals', async () => {
    const s = await setup();
    const a = await postMovement(s, 'salary', 'bank', '7900000');
    const b = await postMovement(s, 'bank', 'food', '125050');
    await postMovement(s, 'bank', 'transport', '30000');
    await reverse(s, b, { reason: 'duplicate' });
    await reverse(s, a, { reason: 'wrong_amount' });
    const { rows } = await t.pg.query(
      `select coalesce(sum(case when direction = 'debit' then amount_minor else -amount_minor end), 0)::text as net from journal_lines`,
    );
    expect(rows).toEqual([{ net: '0' }]);
    const bal = await s.balances();
    expect(bal.bank).toBe('-30000');
    expect(bal.transport).toBe('30000');
    expect(await t.db.execute(sql`select 1 from journal_entries`).then((r) => r.rows)).toHaveLength(5);
  });
});
