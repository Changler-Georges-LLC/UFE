import { and, eq } from 'drizzle-orm';
import type { Database } from '../db/database';
import { accounts, memberContributionAccounts, memberPayableAccounts, memberReceivableAccounts, memberships } from '../db/schema';
import type { AccountsService } from '../ledger/accounts.service';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

/**
 * Each member's own household-wide accounts, opened the first time they are needed:
 *  - payable — what the household owes them for bills they paid (US-035), "Debemos a Ana";
 *  - contribution — what they have put in (US-036), "Aportes de Ana", equity;
 *  - receivable — what they owe the household for their shares of bills (US-039), "Ana debe al hogar".
 */
const KINDS = {
  payable: { table: memberPayableAccounts, type: 'liability', group: 'group_liability', prefix: '2', name: (e: string) => `Debemos a ${e}` },
  contribution: { table: memberContributionAccounts, type: 'equity', group: 'group_equity', prefix: '3', name: (e: string) => `Aportes de ${e}` },
  receivable: { table: memberReceivableAccounts, type: 'asset', group: 'group_asset', prefix: '1', name: (e: string) => `${e} debe al hogar` },
} as const;

export type MemberAccountKind = keyof typeof KINDS;

export async function memberAccount(
  tx: Tx,
  deps: { accountsService: AccountsService; now: Date },
  space: { id: string; functionalCurrency: string },
  member: { id: string; email: string },
  kind: MemberAccountKind,
): Promise<string> {
  const k = KINDS[kind];
  const [existing] = await tx
    .select()
    .from(k.table)
    .where(and(eq(k.table.spaceId, space.id), eq(k.table.userId, member.id)));
  if (existing) return existing.accountId;
  const [group] = await tx
    .select({ id: accounts.id })
    .from(accounts)
    .where(and(eq(accounts.spaceId, space.id), eq(accounts.templateKey, k.group)));
  const [account] = await tx
    .insert(accounts)
    .values({
      spaceId: space.id,
      parentId: group?.id ?? null,
      code: await deps.accountsService.nextCode(tx, space.id, k.prefix),
      type: k.type,
      name: k.name(member.email),
      visibility: 'space',
      ownerUserId: member.id,
      currency: space.functionalCurrency,
      createdAt: deps.now,
    })
    .returning({ id: accounts.id });
  await tx.insert(k.table).values({ spaceId: space.id, userId: member.id, accountId: account!.id, createdAt: deps.now });
  return account!.id;
}

/** US-040: whether someone is still a member of the space — a former member's history stays listed. */
export async function isActiveMember(db: Pick<Database, 'select'>, spaceId: string, userId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: memberships.id })
    .from(memberships)
    .where(and(eq(memberships.spaceId, spaceId), eq(memberships.userId, userId), eq(memberships.status, 'active')));
  return row !== undefined;
}
