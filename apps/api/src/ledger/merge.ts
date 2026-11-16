import { eq } from 'drizzle-orm';
import type { Database } from '../db/database';
import { accounts } from '../db/schema';

/**
 * DEV-027: which category each merged one now counts as, following chains (A into B, then B into C:
 * A counts as C). Views that total by category pass ids through this; the ledger itself is untouched.
 */
export async function mergeTargets(db: Pick<Database, 'select'>, spaceId: string): Promise<(id: string) => string> {
  const rows = await db.select({ id: accounts.id, into: accounts.mergedIntoId }).from(accounts).where(eq(accounts.spaceId, spaceId));
  const into = new Map(rows.filter((r) => r.into).map((r) => [r.id, r.into!]));
  return (id: string) => {
    let current = id;
    // A chain can be no longer than the number of merges; the guard keeps a bad row from looping.
    for (let hops = 0; into.has(current) && hops <= into.size; hops++) current = into.get(current)!;
    return current;
  };
}
