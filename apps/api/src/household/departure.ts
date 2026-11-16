import { and, asc, eq, sql } from 'drizzle-orm';
import type { Database } from '../db/database';
import { obligations, obligationShares } from '../db/schema';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

/**
 * US-040 / AC-07.7: what a member's departure changes, inside the transaction that ends their
 * membership — and what it does not. Nothing they did is rewritten: their contributions, the bills
 * they paid, what the household owes them or they owe it, past share charges and the accounts they
 * own all stay. What changes is the future: bills still running no longer charge them a share (the
 * others' shares grow back to the whole), and no account is shared with them by name any more.
 */
export async function onDeparture(tx: Tx, spaceId: string, userId: string): Promise<void> {
  const theirs = await tx
    .select({ obligationId: obligationShares.obligationId })
    .from(obligationShares)
    .innerJoin(obligations, eq(obligations.id, obligationShares.obligationId))
    .where(and(eq(obligations.spaceId, spaceId), eq(obligationShares.memberUserId, userId)));
  for (const { obligationId } of theirs) {
    const all = await tx.select().from(obligationShares).where(eq(obligationShares.obligationId, obligationId)).orderBy(asc(obligationShares.createdAt));
    const others = all.filter((s) => s.memberUserId !== userId);
    await tx.delete(obligationShares).where(eq(obligationShares.obligationId, obligationId));
    if (others.length === 0) continue;
    // The others keep their proportions, scaled back up to the whole bill.
    const scaled = rescale(others.map((o) => o.shareBps));
    const values = others.map((o, i) => ({ memberUserId: o.memberUserId, shareBps: scaled[i]!, createdAt: o.createdAt }));
    await tx.insert(obligationShares).values(values.filter((v) => v.shareBps > 0).map((v) => ({ obligationId, ...v })));
  }
  // Shares naming them belong to other members' accounts, which row-level security lets only their
  // owners change; the database removes them for a membership that has ended (migration 0033).
  await tx.execute(sql`select ufe_forget_departed_shares(${spaceId}::uuid, ${userId}::uuid)`);
}

/**
 * Scales shares (basis points) back up to 10000 keeping their proportions: each floored, and the
 * points left over to the largest remainders first, so they add up exactly.
 */
export function rescale(bps: number[]): number[] {
  const kept = bps.reduce((sum, b) => sum + b, 0);
  const parts = bps.map((b, i) => ({ i, base: Math.floor((b * 10000) / kept), rest: (b * 10000) % kept }));
  let left = 10000 - parts.reduce((sum, p) => sum + p.base, 0);
  for (const p of [...parts].sort((x, y) => y.rest - x.rest || x.i - y.i)) {
    if (left <= 0) break;
    p.base += 1;
    left -= 1;
  }
  return parts.map((p) => p.base);
}
