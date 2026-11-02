import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { MIGRATIONS_FOLDER } from '../src/db/migrate';
import { accounts, journalEntries, journalLines, memberships, Role, users } from '../src/db/schema';
import { CHART_TEMPLATES } from '../src/ledger/chart-templates';
import { createTestApp, TestApp } from './test-app';

const PASSWORD = 'clave-segura-2026';

let t: TestApp;

beforeEach(async () => {
  t = await createTestApp();
});
afterEach(async () => {
  await t.close();
});

function request(
  method: 'GET' | 'POST',
  url: string,
  payload?: unknown,
  cookie?: string,
  headers: Record<string, string> = {},
) {
  return t.app.inject({
    method,
    url,
    ...(payload === undefined ? {} : { payload: payload as object }),
    headers: { ...(cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {}), ...headers },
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

async function personalSpace(cookie: string): Promise<string> {
  return (await request('GET', '/v1/auth/session', undefined, cookie)).json().activeSpaceId;
}

type AccountRow = { id: string; templateKey: string | null; balanceMinor: string; isGroup: boolean; type: string };

async function chart(cookie: string, spaceId: string): Promise<Record<string, AccountRow>> {
  const list: AccountRow[] = (await request('GET', `/v1/spaces/${spaceId}/accounts`, undefined, cookie)).json().accounts;
  return Object.fromEntries(list.map((a) => [a.templateKey ?? a.id, a]));
}

/** Expects the database to refuse with one of the ledger's SQLSTATEs (Drizzle wraps it as `cause`). */
async function refusedWith(promise: Promise<unknown>, sqlstate: string): Promise<void> {
  const err = await promise.then(
    () => null,
    (e: unknown) => e as { cause?: { code?: string }; code?: string },
  );
  expect(err, `expected the database to refuse with ${sqlstate}`).not.toBeNull();
  expect(err?.cause?.code ?? err?.code).toBe(sqlstate);
}

let keyCounter = 0;
const freshKey = () => `test-key-${++keyCounter}-${Date.now()}`;

/** "Money moves from one account to another": debit where it lands, credit where it left. */
function movement(from: string, to: string, amountMinor: string, description = 'Movimiento', date = '2026-11-14') {
  return {
    date,
    description,
    lines: [
      { accountId: to, direction: 'debit', amountMinor },
      { accountId: from, direction: 'credit', amountMinor },
    ],
  };
}

function post(cookie: string, spaceId: string, body: unknown, key = freshKey()) {
  return request('POST', `/v1/spaces/${spaceId}/entries`, body, cookie, { 'idempotency-key': key });
}

describe('US-009 record an entry as a movement between two accounts', () => {
  it('posts a movement and both balances follow from the lines', async () => {
    const maria = await signedIn('maria@example.com');
    const space = await personalSpace(maria);
    const before = await chart(maria, space);

    const res = await post(maria, space, movement(before.cash!.id, before.food!.id, '125050', 'Supermercado Nacional'));

    expect(res.statusCode).toBe(201);
    expect(res.json().entry).toMatchObject({
      date: '2026-11-14',
      description: 'Supermercado Nacional',
      currency: 'DOP',
      source: 'manual',
      lines: [
        { lineNo: 1, accountId: before.food!.id, direction: 'debit', amountMinor: '125050' },
        { lineNo: 2, accountId: before.cash!.id, direction: 'credit', amountMinor: '125050' },
      ],
    });
    const after = await chart(maria, space);
    expect(after.food!.balanceMinor).toBe('125050');
    expect(after.cash!.balanceMinor).toBe('-125050');
  });

  it('income lands in the bank as a positive balance on both sides', async () => {
    const maria = await signedIn('maria@example.com');
    const space = await personalSpace(maria);
    const c = await chart(maria, space);

    await post(maria, space, movement(c.salary!.id, c.bank!.id, '7900000', 'Salario de noviembre'));

    const after = await chart(maria, space);
    expect(after.bank!.balanceMinor).toBe('7900000');
    expect(after.salary!.balanceMinor).toBe('7900000');
  });

  it('a split purchase is one entry with several lines', async () => {
    const maria = await signedIn('maria@example.com');
    const space = await personalSpace(maria);
    const c = await chart(maria, space);

    const res = await post(maria, space, {
      date: '2026-11-14',
      description: 'Supermercado: comida y limpieza',
      lines: [
        { accountId: c.food!.id, direction: 'debit', amountMinor: '324000' },
        { accountId: c.other_expense!.id, direction: 'debit', amountMinor: '162000' },
        { accountId: c.cash!.id, direction: 'credit', amountMinor: '486000' },
      ],
    });

    expect(res.statusCode).toBe(201);
    expect(res.json().entry.lines).toHaveLength(3);
  });

  it('INV-13: amounts are whole minor units, never decimals', async () => {
    const maria = await signedIn('maria@example.com');
    const space = await personalSpace(maria);
    const c = await chart(maria, space);
    for (const amountMinor of ['12.50', '1e3', '-500', '0', '007', 12345]) {
      const res = await post(maria, space, movement(c.cash!.id, c.food!.id, amountMinor as string));
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe('validation_failed');
    }
  });

  it('carries amounts beyond a JavaScript number exactly', async () => {
    const maria = await signedIn('maria@example.com');
    const space = await personalSpace(maria);
    const c = await chart(maria, space);
    const huge = '9007199254740993'; // 2^53 + 1: a float would round it.

    await post(maria, space, movement(c.opening_balance!.id, c.bank!.id, huge));

    expect((await chart(maria, space)).bank!.balanceMinor).toBe(huge);
  });
});

describe('AC-02.1 an entry that does not balance is refused', () => {
  it('with a typed error, and nothing is written', async () => {
    const maria = await signedIn('maria@example.com');
    const space = await personalSpace(maria);
    const c = await chart(maria, space);

    const res = await post(maria, space, {
      date: '2026-11-14',
      description: 'Descuadrado',
      lines: [
        { accountId: c.food!.id, direction: 'debit', amountMinor: '1000' },
        { accountId: c.cash!.id, direction: 'credit', amountMinor: '999' },
      ],
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error).toEqual({
      code: 'entry_unbalanced',
      message: 'Debits must equal credits.',
      details: { debitsMinor: '1000', creditsMinor: '999' },
    });
    expect(await t.db.select().from(journalEntries)).toHaveLength(0);
    expect(await t.db.select().from(journalLines)).toHaveLength(0);
  });

  it('a single line is refused', async () => {
    const maria = await signedIn('maria@example.com');
    const space = await personalSpace(maria);
    const c = await chart(maria, space);
    const res = await post(maria, space, {
      date: '2026-11-14',
      description: 'Una sola línea',
      lines: [{ accountId: c.food!.id, direction: 'debit', amountMinor: '1000' }],
    });
    expect(res.statusCode).toBe(400);
  });
});

describe('the database enforces the ledger rules on its own (EDS 1.1)', () => {
  async function seedEntry(): Promise<{ entryId: string; spaceId: string; food: string; cash: string; userId: string }> {
    const maria = await signedIn('maria@example.com');
    const spaceId = await personalSpace(maria);
    const c = await chart(maria, spaceId);
    const entryId = (await post(maria, spaceId, movement(c.cash!.id, c.food!.id, '5000'))).json().entry.id;
    const [user] = await t.db.select().from(users);
    return { entryId, spaceId, food: c.food!.id, cash: c.cash!.id, userId: user!.id };
  }

  it('INV-01: an unbalanced entry written directly is refused at commit', async () => {
    const { spaceId, food, cash, userId } = await seedEntry();
    await refusedWith(
      t.db.transaction(async (tx) => {
        const [e] = await tx
          .insert(journalEntries)
          .values({
            spaceId,
            entryDate: '2026-11-14',
            description: 'Directo',
            currency: 'DOP',
            source: 'manual',
            idempotencyKey: 'direct-1',
            requestHash: 'x',
            actorUserId: userId,
          })
          .returning();
        await tx.insert(journalLines).values([
          { entryId: e!.id, lineNo: 1, accountId: food, direction: 'debit', amountMinor: 100n },
          { entryId: e!.id, lineNo: 2, accountId: cash, direction: 'credit', amountMinor: 99n },
        ]);
      }),
      'UF001',
    );
    expect(await t.db.select().from(journalEntries)).toHaveLength(1);
  });

  it('INV-01: an entry with no lines cannot be committed', async () => {
    const { spaceId, userId } = await seedEntry();
    await refusedWith(
      t.db.insert(journalEntries).values({
        spaceId,
        entryDate: '2026-11-14',
        description: 'Vacío',
        currency: 'DOP',
        source: 'manual',
        idempotencyKey: 'direct-2',
        requestHash: 'x',
        actorUserId: userId,
      }),
      'UF001',
    );
  });

  it('INV-02: a posted entry cannot be updated or deleted, nor its lines', async () => {
    const { entryId } = await seedEntry();
    await refusedWith(t.db.update(journalEntries).set({ description: 'Cambiado' }), 'UF002');
    await refusedWith(t.db.delete(journalEntries).where(eq(journalEntries.id, entryId)), 'UF002');
    await refusedWith(t.db.update(journalLines).set({ amountMinor: 1n }), 'UF002');
    await refusedWith(t.db.delete(journalLines), 'UF002');
    await refusedWith(t.db.execute(sql`truncate journal_lines`), 'UF002');
    const [entry] = await t.db.select().from(journalEntries);
    expect(entry?.description).toBe('Movimiento');
  });

  it('FR-005: a line cannot post to another space’s account', async () => {
    const { spaceId, food, userId } = await seedEntry();
    const luis = await signedIn('luis@example.com');
    const theirs = await chart(luis, await personalSpace(luis));
    await refusedWith(
      t.db.transaction(async (tx) => {
        const [e] = await tx
          .insert(journalEntries)
          .values({
            spaceId,
            entryDate: '2026-11-14',
            description: 'Cruzado',
            currency: 'DOP',
            source: 'manual',
            idempotencyKey: 'direct-3',
            requestHash: 'x',
            actorUserId: userId,
          })
          .returning();
        await tx.insert(journalLines).values([
          { entryId: e!.id, lineNo: 1, accountId: food, direction: 'debit', amountMinor: 100n },
          { entryId: e!.id, lineNo: 2, accountId: theirs.cash!.id, direction: 'credit', amountMinor: 100n },
        ]);
      }),
      'UF003',
    );
  });

  it('an entry must be in the space’s own currency', async () => {
    const { spaceId, userId } = await seedEntry();
    await refusedWith(
      t.db.insert(journalEntries).values({
        spaceId,
        entryDate: '2026-11-14',
        description: 'Dólares',
        currency: 'USD',
        source: 'manual',
        idempotencyKey: 'direct-4',
        requestHash: 'x',
        actorUserId: userId,
      }),
      'UF005',
    );
  });

  it('INV-05: one idempotency key per space', async () => {
    const { spaceId, userId } = await seedEntry();
    const [existing] = await t.db.select().from(journalEntries);
    await expect(
      t.db.insert(journalEntries).values({
        spaceId,
        entryDate: '2026-11-14',
        description: 'Repetido',
        currency: 'DOP',
        source: 'manual',
        idempotencyKey: existing!.idempotencyKey,
        requestHash: 'x',
        actorUserId: userId,
      }),
    ).rejects.toThrow();
  });
});

describe('FR-018 idempotency', () => {
  it('AC-02.4: the same key twice creates one entry and returns the original', async () => {
    const maria = await signedIn('maria@example.com');
    const space = await personalSpace(maria);
    const c = await chart(maria, space);
    const body = movement(c.cash!.id, c.food!.id, '25000');

    const first = await post(maria, space, body, 'offline-entry-0001');
    const second = await post(maria, space, body, 'offline-entry-0001');

    expect(second.statusCode).toBe(first.statusCode);
    expect(second.json()).toEqual(first.json());
    expect(await t.db.select().from(journalEntries)).toHaveLength(1);
    expect((await chart(maria, space)).food!.balanceMinor).toBe('25000');
  });

  it('a key reused for a different entry is refused', async () => {
    const maria = await signedIn('maria@example.com');
    const space = await personalSpace(maria);
    const c = await chart(maria, space);
    await post(maria, space, movement(c.cash!.id, c.food!.id, '25000'), 'offline-entry-0002');

    const res = await post(maria, space, movement(c.cash!.id, c.food!.id, '99999'), 'offline-entry-0002');

    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('idempotency_key_reused');
  });

  it('the same key in two different spaces makes two entries', async () => {
    const maria = await signedIn('maria@example.com');
    const personal = await personalSpace(maria);
    const casa = (await request('POST', '/v1/spaces', { kind: 'household', name: 'Casa' }, maria)).json().space.id;
    const p = await chart(maria, personal);
    const h = await chart(maria, casa);
    expect((await post(maria, personal, movement(p.cash!.id, p.food!.id, '100'), 'shared-key-0001')).statusCode).toBe(201);
    expect((await post(maria, casa, movement(h.cash!.id, h.food!.id, '100'), 'shared-key-0001')).statusCode).toBe(201);
  });

  it.each([undefined, 'short', 'has spaces in it', 'x'.repeat(101)])('requires a usable key (%j)', async (key) => {
    const maria = await signedIn('maria@example.com');
    const space = await personalSpace(maria);
    const c = await chart(maria, space);
    const res = await request(
      'POST',
      `/v1/spaces/${space}/entries`,
      movement(c.cash!.id, c.food!.id, '100'),
      maria,
      key === undefined ? {} : { 'idempotency-key': key },
    );
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('idempotency_key_required');
  });
});

describe('who can post where', () => {
  it('an account from another space is refused like an unknown one', async () => {
    const maria = await signedIn('maria@example.com');
    const luis = await signedIn('luis@example.com');
    const mine = await personalSpace(maria);
    const c = await chart(maria, mine);
    const theirs = await chart(luis, await personalSpace(luis));

    const res = await post(maria, mine, movement(theirs.cash!.id, c.food!.id, '100'));

    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatchObject({ code: 'account_not_found', details: { accountId: theirs.cash!.id } });
  });

  it('a group account cannot receive entries', async () => {
    const maria = await signedIn('maria@example.com');
    const space = await personalSpace(maria);
    const c = await chart(maria, space);
    const res = await post(maria, space, movement(c.cash!.id, c.group_expense!.id, '100'));
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('account_not_postable');
  });

  it('nobody posts into a space they do not belong to', async () => {
    const maria = await signedIn('maria@example.com');
    const luis = await signedIn('luis@example.com');
    const space = await personalSpace(maria);
    const c = await chart(maria, space);
    const res = await post(luis, space, movement(c.cash!.id, c.food!.id, '100'));
    expect(res.statusCode).toBe(403);
    expect((await request('GET', `/v1/spaces/${space}/accounts`, undefined, luis)).statusCode).toBe(403);
    expect((await request('GET', `/v1/spaces/${space}/entries`, undefined, luis)).statusCode).toBe(403);
  });

  it.each([
    ['contributor', 201],
    ['viewer', 403],
    ['professional', 403],
  ] as const)('a %s may post: %s', async (role, status) => {
    const maria = await signedIn('maria@example.com');
    const luis = await signedIn('luis@example.com');
    const colmado = (await request('POST', '/v1/spaces', { kind: 'business', name: 'Colmado' }, maria)).json().space.id;
    const [user] = await t.db.select().from(users).where(eq(users.email, 'luis@example.com'));
    await t.db.insert(memberships).values({ spaceId: colmado, userId: user!.id, role: role as Role });
    const c = await chart(luis, colmado);

    const res = await post(luis, colmado, movement(c.cash_register!.id, c.rent!.id, '100'));

    expect(res.statusCode).toBe(status);
  });

  it('requires a signed-in user', async () => {
    const res = await request('POST', '/v1/spaces/6f1c1f5e-2b51-4c35-9a3e-5d1f0a7c9b10/entries', {}, undefined, {
      'idempotency-key': freshKey(),
    });
    expect(res.statusCode).toBe(401);
  });
});

describe('recent entries', () => {
  it('lists newest first with their lines', async () => {
    const maria = await signedIn('maria@example.com');
    const space = await personalSpace(maria);
    const c = await chart(maria, space);
    await post(maria, space, movement(c.salary!.id, c.bank!.id, '100', 'Antes', '2026-11-01'));
    await post(maria, space, movement(c.bank!.id, c.food!.id, '50', 'Después', '2026-11-10'));

    const list = (await request('GET', `/v1/spaces/${space}/entries`, undefined, maria)).json().entries;

    expect(list.map((e: { description: string }) => e.description)).toEqual(['Después', 'Antes']);
    expect(list[0].lines).toHaveLength(2);
  });
});

describe('FR-021 chart of accounts', () => {
  it.each(['personal', 'household', 'business'] as const)('a new %s space starts with its template chart', async (kind) => {
    const maria = await signedIn('maria@example.com');
    const space =
      kind === 'personal'
        ? await personalSpace(maria)
        : (await request('POST', '/v1/spaces', { kind, name: 'Espacio' }, maria)).json().space.id;

    const list = (await request('GET', `/v1/spaces/${space}/accounts`, undefined, maria)).json().accounts;

    expect(list.map((a: { templateKey: string }) => a.templateKey).sort()).toEqual(
      CHART_TEMPLATES[kind].map((t) => t.key).sort(),
    );
    expect(list.every((a: { balanceMinor: string }) => a.balanceMinor === '0')).toBe(true);
  });

  it('every non-group account sits under its type’s group', async () => {
    for (const [kind, template] of Object.entries(CHART_TEMPLATES)) {
      for (const t of template.filter((a) => !a.group)) {
        const parent = template.find((p) => p.key === t.parent);
        expect(parent?.type, `${kind}.${t.key}`).toBe(t.type);
      }
    }
  });

  it('spaces created before the ledger receive their chart in the migration', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ufe-migrations-'));
    try {
      cpSync(MIGRATIONS_FOLDER, dir, { recursive: true });
      const journalPath = join(dir, 'meta', '_journal.json');
      const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
      writeFileSync(
        journalPath,
        JSON.stringify({ ...journal, entries: journal.entries.filter((e: { tag: string }) => e.tag < '0005') }),
      );
      const pg = new PGlite();
      const db = drizzle(pg);
      await migrate(db, { migrationsFolder: dir });
      await db.execute(sql`insert into users (email, password_hash) values ('antes@example.com', 'x')`);
      await db.execute(
        sql`insert into spaces (kind, owner_user_id) select 'personal', id from users where email = 'antes@example.com'`,
      );
      await db.execute(
        sql`insert into spaces (kind, name, owner_user_id) select 'business', 'Colmado', id from users where email = 'antes@example.com'`,
      );

      await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });

      const { rows } = await pg.query<{ kind: string; keys: string[] }>(
        `select s.kind, array_agg(a.template_key order by a.template_key) as keys
           from spaces s join accounts a on a.space_id = s.id group by s.kind order by s.kind`,
      );
      expect(rows).toEqual([
        { kind: 'business', keys: CHART_TEMPLATES.business.map((t) => t.key).sort() },
        { kind: 'personal', keys: CHART_TEMPLATES.personal.map((t) => t.key).sort() },
      ]);
      const { rows: orphans } = await pg.query(
        `select 1 from accounts a where not a.is_group and a.parent_id is null`,
      );
      expect(orphans).toEqual([]);
      await pg.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('the database will not let an account with entries be deleted', async () => {
    const maria = await signedIn('maria@example.com');
    const space = await personalSpace(maria);
    const c = await chart(maria, space);
    await post(maria, space, movement(c.cash!.id, c.food!.id, '100'));
    await expect(t.db.delete(accounts).where(eq(accounts.id, c.food!.id))).rejects.toThrow();
  });
});
