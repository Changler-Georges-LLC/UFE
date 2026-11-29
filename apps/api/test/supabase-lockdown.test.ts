import { sql } from 'drizzle-orm';
import { afterEach, expect, it } from 'vitest';
import { createTestApp, TestApp } from './test-app';

let t: TestApp;

afterEach(async () => {
  await t.close();
});

const rows = async <T>(query: ReturnType<typeof sql>) => ((await t.db.execute(query)) as unknown as { rows: T[] }).rows;

it('no function in public is callable by a role outside ufe_app, as the Supabase Data API roles are', async () => {
  t = await createTestApp();
  await t.db.execute(sql`create role data_api_probe nologin`);
  const callable = await rows<{ name: string }>(sql`
    select p.proname as name from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and has_function_privilege('data_api_probe', p.oid, 'execute')`);
  expect(callable).toEqual([]);
  const forApp = await rows<{ ok: boolean }>(sql`select has_function_privilege('ufe_app', 'ufe_hidden_account(uuid, uuid)', 'execute') as ok`);
  expect(forApp[0]?.ok).toBe(true);
});
