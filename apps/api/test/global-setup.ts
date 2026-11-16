import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import type { TestProject } from 'vitest/node';
import { MIGRATIONS_FOLDER } from '../src/db/migrate';

declare module 'vitest' {
  interface ProvidedContext {
    /** A tarball of a freshly migrated PGlite data directory; every test boots its own copy. */
    migratedDataDir: string;
  }
}

/**
 * Starting PGlite from nothing runs initdb, which costs far more than the migrations themselves.
 * Migrate once per run and let each test load the resulting data directory instead.
 */
export default async function setup(project: TestProject): Promise<() => void> {
  const pg = new PGlite();
  await migrate(drizzle(pg), { migrationsFolder: MIGRATIONS_FOLDER });
  const dump = await pg.dumpDataDir('none');
  await pg.close();

  const dir = mkdtempSync(join(tmpdir(), 'ufe-pglite-'));
  const file = join(dir, 'migrated.tar');
  writeFileSync(file, Buffer.from(await dump.arrayBuffer()));
  project.provide('migratedDataDir', file);

  return () => rmSync(dir, { recursive: true, force: true });
}
