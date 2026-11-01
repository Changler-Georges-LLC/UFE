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
import { memberships, sessions, spaces, users } from '../src/db/schema';
import { createTestApp, TestApp } from './test-app';

const PASSWORD = 'clave-segura-2026';

let t: TestApp;

beforeEach(async () => {
  t = await createTestApp();
});
afterEach(async () => {
  await t.close();
});

function request(method: 'GET' | 'POST', url: string, payload?: unknown, cookie?: string) {
  return t.app.inject({
    method,
    url,
    ...(payload === undefined ? {} : { payload: payload as object }),
    headers: cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {},
  });
}

function lastVerifyToken(): string {
  const job = [...t.mail.jobs].reverse().find((j) => j.kind === 'verify-email');
  if (job?.kind !== 'verify-email') throw new Error('no verification email');
  return new URL(job.verifyUrl).searchParams.get('token')!;
}

async function register(email: string) {
  await request('POST', '/v1/auth/register', { email, password: PASSWORD });
}

async function signedIn(email: string): Promise<string> {
  await register(email);
  await request('POST', '/v1/auth/verify', { token: lastVerifyToken() });
  const res = await request('POST', '/v1/auth/session', { email, password: PASSWORD });
  const cookie = res.cookies.find((c) => c.name === SESSION_COOKIE);
  if (!cookie) throw new Error(`sign-in failed: ${res.body}`);
  return cookie.value;
}

async function userId(email: string): Promise<string> {
  const [user] = await t.db.select().from(users).where(eq(users.email, email));
  return user!.id;
}

describe('US-003 a personal space is created automatically', () => {
  it('FR-004: registering creates exactly one personal space, owned by the new user', async () => {
    await register('maria@example.com');
    const id = await userId('maria@example.com');

    const owned = await t.db.select().from(spaces).where(eq(spaces.ownerUserId, id));
    expect(owned).toHaveLength(1);
    expect(owned[0]).toMatchObject({
      kind: 'personal',
      name: null,
      functionalCurrency: 'DOP',
      timezone: 'America/Santo_Domingo',
    });

    const members = await t.db.select().from(memberships).where(eq(memberships.spaceId, owned[0]!.id));
    expect(members).toEqual([expect.objectContaining({ userId: id, role: 'owner', status: 'active' })]);
  });

  it('AC-01.1: the space exists but nothing can reach it until the email is verified', async () => {
    await register('maria@example.com');

    expect((await request('GET', '/v1/spaces')).statusCode).toBe(401);
    const signIn = await request('POST', '/v1/auth/session', { email: 'maria@example.com', password: PASSWORD });
    expect(signIn.statusCode).toBe(403);
    expect(signIn.cookies.find((c) => c.name === SESSION_COOKIE)).toBeUndefined();
  });

  it('FR-004: after sign-in the personal space is the active, default landing space', async () => {
    const cookie = await signedIn('maria@example.com');

    const res = await request('GET', '/v1/spaces', undefined, cookie);

    expect(res.statusCode).toBe(200);
    const list = res.json().spaces;
    expect(list).toEqual([
      expect.objectContaining({ kind: 'personal', role: 'owner', functionalCurrency: 'DOP', isActive: true }),
    ]);
    const session = await request('GET', '/v1/auth/session', undefined, cookie);
    expect(session.json().activeSpaceId).toBe(list[0].id);
  });

  it('a repeated registration does not create a second space', async () => {
    await register('maria@example.com');
    await register('maria@example.com');
    const id = await userId('maria@example.com');
    expect(await t.db.select().from(spaces).where(eq(spaces.ownerUserId, id))).toHaveLength(1);
  });

  it('the database refuses a second personal space for the same user', async () => {
    await register('maria@example.com');
    const id = await userId('maria@example.com');
    await expect(t.db.insert(spaces).values({ kind: 'personal', ownerUserId: id })).rejects.toThrow();
  });

  it('the database refuses an unnamed household or business space', async () => {
    await register('maria@example.com');
    const id = await userId('maria@example.com');
    await expect(t.db.insert(spaces).values({ kind: 'business', ownerUserId: id })).rejects.toThrow();
    await expect(
      t.db.insert(spaces).values({ kind: 'business', ownerUserId: id, name: 'Colmado', functionalCurrency: 'pesos' }),
    ).rejects.toThrow();
  });

  it('a session created before spaces existed still lands in the personal space', async () => {
    const cookie = await signedIn('maria@example.com');
    await t.db.update(sessions).set({ activeSpaceId: null });
    const res = await request('GET', '/v1/spaces', undefined, cookie);
    expect(res.json().spaces[0].isActive).toBe(true);
  });
});

describe('space isolation (FR-009)', () => {
  it('a user sees only their own space', async () => {
    const maria = await signedIn('maria@example.com');
    const luis = await signedIn('luis@example.com');

    const mine = (await request('GET', '/v1/spaces', undefined, maria)).json().spaces;
    const his = (await request('GET', '/v1/spaces', undefined, luis)).json().spaces;

    expect(mine).toHaveLength(1);
    expect(his).toHaveLength(1);
    expect(mine[0].id).not.toBe(his[0].id);
  });

  it('AC-01.4: another user’s space is forbidden, and so is one that does not exist', async () => {
    const maria = await signedIn('maria@example.com');
    const luis = await signedIn('luis@example.com');
    const luisSpace = (await request('GET', '/v1/spaces', undefined, luis)).json().spaces[0].id;

    const theirs = await request('GET', `/v1/spaces/${luisSpace}`, undefined, maria);
    const missing = await request('GET', '/v1/spaces/6f1c1f5e-2b51-4c35-9a3e-5d1f0a7c9b10', undefined, maria);

    expect(theirs.statusCode).toBe(403);
    expect(theirs.json().error.code).toBe('forbidden');
    expect(missing.statusCode).toBe(403);
    expect(missing.json()).toEqual(theirs.json());
  });

  it('a member can read their own space by id', async () => {
    const maria = await signedIn('maria@example.com');
    const id = (await request('GET', '/v1/spaces', undefined, maria)).json().spaces[0].id;
    const res = await request('GET', `/v1/spaces/${id}`, undefined, maria);
    expect(res.statusCode).toBe(200);
    expect(res.json().space).toMatchObject({ id, kind: 'personal', role: 'owner' });
  });

  it('a removed membership grants nothing', async () => {
    const maria = await signedIn('maria@example.com');
    const id = (await request('GET', '/v1/spaces', undefined, maria)).json().spaces[0].id;
    await t.db.update(memberships).set({ status: 'removed', removedAt: t.clock.now() });

    expect((await request('GET', '/v1/spaces', undefined, maria)).json().spaces).toEqual([]);
    expect((await request('GET', `/v1/spaces/${id}`, undefined, maria)).statusCode).toBe(403);
  });
});

describe('FR-004 backfill', () => {
  it('accounts created before spaces existed each receive a personal space', async () => {
    // Apply only the migrations that came before spaces, add a user, then apply the rest.
    const dir = mkdtempSync(join(tmpdir(), 'ufe-migrations-'));
    try {
      cpSync(MIGRATIONS_FOLDER, dir, { recursive: true });
      const journalPath = join(dir, 'meta', '_journal.json');
      const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
      const before = journal.entries.filter((e: { tag: string }) => e.tag < '0002');
      writeFileSync(journalPath, JSON.stringify({ ...journal, entries: before }));

      const pg = new PGlite();
      const db = drizzle(pg);
      await migrate(db, { migrationsFolder: dir });
      await db.execute(
        sql`insert into users (email, password_hash) values ('antes@example.com', 'x'), ('tambien@example.com', 'x')`,
      );

      await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });

      const { rows } = await pg.query<{ email: string; kind: string; role: string }>(
        `select u.email, s.kind, m.role from users u
           join spaces s on s.owner_user_id = u.id
           join memberships m on m.space_id = s.id and m.user_id = u.id
         order by u.email`,
      );
      expect(rows).toEqual([
        { email: 'antes@example.com', kind: 'personal', role: 'owner' },
        { email: 'tambien@example.com', kind: 'personal', role: 'owner' },
      ]);
      await pg.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
