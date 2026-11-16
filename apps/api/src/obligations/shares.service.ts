import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, isNull, gte, or, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { Privacy } from '../db/privacy';
import {
  accounts,
  journalEntries,
  journalLines,
  memberReceivableAccounts,
  memberships,
  Obligation,
  obligations,
  obligationShares,
  shareCharges,
  shareSettlements,
  spaces,
  User,
  users,
} from '../db/schema';
import { isActiveMember, memberAccount } from '../household/member-accounts';
import { AccountsService } from '../ledger/accounts.service';
import { dbRefusal, isUniqueViolation } from '../ledger/ledger.service';
import { SpacesService } from '../spaces/spaces.service';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
type SpaceLike = { id: string; kind: 'personal' | 'household' | 'business'; functionalCurrency: string };

export interface ShareView {
  memberUserId: string;
  email: string;
  shareBps: number;
}

export interface MemberShareBalance {
  userId: string;
  email: string;
  /** US-040: no longer a member — what they owe stays, and can still be settled. */
  former: boolean;
  /** What the member still owes the household for their shares: their receivable's balance. */
  owedMinor: string;
  charges: { obligationId: string; payee: string; dueOn: string; amountMinor: string }[];
  settlements: { id: string; toAccountId: string; amountMinor: string; settledOn: string }[];
}

/** Kinds a household shares between members; a debt's plan and a personal agreement are not bills. */
const SHAREABLE = new Set(['one_off', 'recurring_bill', 'subscription', 'family_support']);

/**
 * Splits `total` by basis points so the parts add up exactly: each part floored, and the minor units
 * left over go to the largest remainders first (as with split purchases, INV-14).
 */
export function splitByBps(total: bigint, shares: { key: string; bps: number }[]): Map<string, bigint> {
  const parts = shares.map((s) => {
    const exact = total * BigInt(s.bps);
    return { key: s.key, base: exact / 10000n, rest: exact % 10000n };
  });
  let left = total - parts.reduce((sum, p) => sum + p.base, 0n);
  for (const p of [...parts].sort((a, b) => Number(b.rest - a.rest) || a.key.localeCompare(b.key))) {
    if (left <= 0n) break;
    p.base += 1n;
    left -= 1n;
  }
  return new Map(parts.map((p) => [p.key, p.base]));
}

/** Equal shares in basis points, the remainder to the first members, so they add to 10000. */
export function equalBps(count: number): number[] {
  const base = Math.floor(10000 / count);
  return Array.from({ length: count }, (_, i) => base + (i < 10000 - base * count ? 1 : 0));
}

/**
 * US-039 / FR-076, FR-077. A household bill belongs to the members who share it: the same bill
 * recorded by two members is one obligation with two shares, and when the household pays it, each
 * member's share becomes what they owe the household — household spending counts the bill once.
 */
@Injectable()
export class SharesService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly accountsService: AccountsService,
    private readonly privacy: Privacy,
  ) {}

  /**
   * FR-077: the bill another member already recorded — same payee, amount, kind and cadence, first
   * date within the household's window, still running — that this one would duplicate.
   */
  async duplicateOf(
    space: { id: string; kind: string },
    actor: User,
    input: { kind: string; payee: string; amountMinor: string; cadence: string; startsOn: string },
    today: string,
  ): Promise<Obligation | null> {
    if (space.kind !== 'household' || !SHAREABLE.has(input.kind)) return null;
    const [settings] = await this.db.select({ days: spaces.sharedBillWindowDays }).from(spaces).where(eq(spaces.id, space.id));
    const days = settings?.days ?? 0;
    if (days === 0) return null;
    const candidates = await this.db
      .select()
      .from(obligations)
      .where(
        and(
          eq(obligations.spaceId, space.id),
          eq(obligations.kind, input.kind as Obligation['kind']),
          eq(obligations.cadence, input.cadence as Obligation['cadence']),
          eq(obligations.amountMinor, BigInt(input.amountMinor)),
          sql`lower(btrim(${obligations.payee})) = lower(btrim(${input.payee}))`,
          sql`abs(${obligations.startsOn} - ${input.startsOn}::date) <= ${days}`,
          or(isNull(obligations.endsOn), gte(obligations.endsOn, today)),
        ),
      )
      .orderBy(asc(obligations.createdAt));
    for (const c of candidates) {
      const shares = await this.db.select().from(obligationShares).where(eq(obligationShares.obligationId, c.id));
      // Recorded again by someone already sharing it is a second bill, not a duplicate.
      if (!shares.some((s) => s.memberUserId === actor.id)) return c;
    }
    return null;
  }

  /** A new household bill belongs to whoever recorded it, until it is shared. */
  async attributeNew(tx: Pick<Database, 'insert'>, space: { kind: string }, obligation: { id: string; kind: string }, actor: User): Promise<void> {
    if (space.kind !== 'household' || !SHAREABLE.has(obligation.kind)) return;
    await tx.insert(obligationShares).values({ obligationId: obligation.id, memberUserId: actor.id, shareBps: 10000, createdAt: this.clock.now() });
  }

  /** AC-07.5: the second member recording it joins it; the shares split evenly between them. */
  async join(obligation: Obligation, actor: User): Promise<void> {
    await this.db.transaction(async (tx) => {
      const current = await tx.select().from(obligationShares).where(eq(obligationShares.obligationId, obligation.id)).orderBy(asc(obligationShares.createdAt));
      const members = [...current.map((s) => s.memberUserId), actor.id];
      const bps = equalBps(members.length);
      await tx.delete(obligationShares).where(eq(obligationShares.obligationId, obligation.id));
      await tx.insert(obligationShares).values(members.map((m, i) => ({ obligationId: obligation.id, memberUserId: m, shareBps: bps[i]!, createdAt: this.clock.now() })));
    });
  }

  /** AC-07.6: who carries what share of a bill — 60/40, say. The shares add up to the whole. */
  async setShares(actor: User, spaceId: string, obligationId: string, input: { memberUserId: string; shareBps: number }[]): Promise<ShareView[]> {
    const space = await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    if (space.kind !== 'household') throw new AppError(HttpStatus.CONFLICT, 'household_only', 'Bills are shared between members of a household.');
    const [obligation] = await this.db.select().from(obligations).where(and(eq(obligations.id, obligationId), eq(obligations.spaceId, spaceId)));
    if (!obligation) throw new AppError(HttpStatus.NOT_FOUND, 'obligation_not_found', 'No obligation with this id in the space.');
    if (!SHAREABLE.has(obligation.kind)) throw new AppError(HttpStatus.BAD_REQUEST, 'not_shareable', 'Only a household bill is shared.');
    const ids = [...new Set(input.map((s) => s.memberUserId))];
    if (ids.length !== input.length) throw new AppError(HttpStatus.BAD_REQUEST, 'duplicate_member', 'Each member once.');
    if (input.reduce((s, x) => s + x.shareBps, 0) !== 10000) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'shares_not_whole', 'The shares must add up to the whole bill.');
    }
    const found = await this.db
      .select({ userId: memberships.userId })
      .from(memberships)
      .where(and(eq(memberships.spaceId, spaceId), eq(memberships.status, 'active'), inArray(memberships.userId, ids)));
    const missing = ids.filter((id) => !found.some((f) => f.userId === id));
    if (missing.length > 0) throw new AppError(HttpStatus.BAD_REQUEST, 'not_a_member', 'Share only with members of this household.', { userIds: missing });
    await this.db.transaction(async (tx) => {
      await tx.delete(obligationShares).where(eq(obligationShares.obligationId, obligation.id));
      await tx.insert(obligationShares).values(input.map((s) => ({ obligationId: obligation.id, memberUserId: s.memberUserId, shareBps: s.shareBps, createdAt: this.clock.now() })));
    });
    return this.sharesOf([obligation.id]).then((m) => m.get(obligation.id) ?? []);
  }

  /** FR-077: how many days apart two members may record the same bill and still have one. */
  async window(userId: string, spaceId: string): Promise<{ windowDays: number }> {
    const space = await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const [row] = await this.db.select({ days: spaces.sharedBillWindowDays }).from(spaces).where(eq(spaces.id, space.id));
    return { windowDays: row!.days };
  }

  async setWindow(actor: User, spaceId: string, windowDays: number): Promise<{ windowDays: number }> {
    const space = await this.spaces.requirePermission(actor.id, spaceId, 'ledger.accounts');
    if (space.kind !== 'household') throw new AppError(HttpStatus.CONFLICT, 'household_only', 'Bills are shared between members of a household.');
    await this.db.update(spaces).set({ sharedBillWindowDays: windowDays }).where(eq(spaces.id, spaceId));
    return { windowDays };
  }

  async sharesOf(obligationIds: string[]): Promise<Map<string, ShareView[]>> {
    if (obligationIds.length === 0) return new Map();
    const rows = await this.db
      .select({ obligationId: obligationShares.obligationId, memberUserId: obligationShares.memberUserId, shareBps: obligationShares.shareBps, email: users.email })
      .from(obligationShares)
      .innerJoin(users, eq(users.id, obligationShares.memberUserId))
      .where(inArray(obligationShares.obligationId, obligationIds))
      .orderBy(asc(obligationShares.createdAt));
    const out = new Map<string, ShareView[]>();
    for (const r of rows) out.set(r.obligationId, [...(out.get(r.obligationId) ?? []), { memberUserId: r.memberUserId, email: r.email, shareBps: r.shareBps }]);
    return out;
  }

  /**
   * AC-07.6: inside the payment's transaction, each member's share of a bill shared by two or more
   * becomes a receivable: Dr "<member> debe al hogar" · Cr "Aportes de <member>". The bill itself is
   * the household's expense once; nothing here is spending or income.
   */
  async charge(tx: Tx, space: SpaceLike, obligation: Obligation, dueOn: string, paidOn: string, total: bigint, actor: User): Promise<void> {
    if (space.kind !== 'household') return;
    const shares = await tx
      .select({ memberUserId: obligationShares.memberUserId, shareBps: obligationShares.shareBps, email: users.email })
      .from(obligationShares)
      .innerJoin(users, eq(users.id, obligationShares.memberUserId))
      .where(eq(obligationShares.obligationId, obligation.id));
    if (shares.length < 2) return;
    const parts = splitByBps(
      total,
      shares.map((s) => ({ key: s.memberUserId, bps: s.shareBps })),
    );
    const deps = { accountsService: this.accountsService, now: this.clock.now() };
    const [entry] = await tx
      .insert(journalEntries)
      .values({
        spaceId: space.id,
        entryDate: paidOn,
        description: `Partes de ${obligation.payee}`,
        currency: space.functionalCurrency,
        source: 'system',
        idempotencyKey: `share-charge:${obligation.id}:${dueOn}`,
        requestHash: createHash('sha256').update(`${obligation.id}:${dueOn}:${total}`).digest('hex'),
        actorUserId: actor.id,
        createdAt: this.clock.now(),
      })
      .returning({ id: journalEntries.id });
    let lineNo = 0;
    for (const s of shares) {
      const amount = parts.get(s.memberUserId) ?? 0n;
      if (amount <= 0n) continue;
      const member = { id: s.memberUserId, email: s.email };
      const receivable = await memberAccount(tx, deps, space, member, 'receivable');
      const contribution = await memberAccount(tx, deps, space, member, 'contribution');
      await tx.insert(journalLines).values([
        { entryId: entry!.id, lineNo: ++lineNo, accountId: receivable, direction: 'debit', amountMinor: amount },
        { entryId: entry!.id, lineNo: ++lineNo, accountId: contribution, direction: 'credit', amountMinor: amount },
      ]);
      await tx.insert(shareCharges).values({ spaceId: space.id, obligationId: obligation.id, dueOn, memberUserId: s.memberUserId, amountMinor: amount, entryId: entry!.id, createdAt: this.clock.now() });
    }
  }

  /** What each member owes the household for their shares, and how it came about. */
  async balances(userId: string, spaceId: string): Promise<MemberShareBalance[]> {
    const space = await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    if (space.kind !== 'household') return [];
    const links = await this.db.select().from(memberReceivableAccounts).where(eq(memberReceivableAccounts.spaceId, spaceId));
    const out: MemberShareBalance[] = [];
    for (const link of links) out.push(await this.balanceOf(spaceId, link.userId));
    return out.sort((a, b) => Number(BigInt(b.owedMinor) - BigInt(a.owedMinor)) || a.email.localeCompare(b.email));
  }

  /** A member pays their share in: Dr a household-wide account · Cr what they owe. Never more than owed. */
  async settle(actor: User, spaceId: string, memberUserId: string, idempotencyKey: string, input: { toAccountId: string; amountMinor?: string; settledOn?: string }): Promise<MemberShareBalance> {
    const space = await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    if (space.kind !== 'household') throw new AppError(HttpStatus.CONFLICT, 'household_only', 'Bills are shared between members of a household.');
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(this.clock.now());
    const requestHash = createHash('sha256').update(JSON.stringify(['share-settle', memberUserId, input.toAccountId, input.amountMinor ?? null, input.settledOn ?? null])).digest('hex');
    const [replay] = await this.db.select().from(shareSettlements).where(and(eq(shareSettlements.spaceId, spaceId), eq(shareSettlements.idempotencyKey, idempotencyKey)));
    if (replay) {
      if (replay.requestHash !== requestHash) throw new AppError(HttpStatus.CONFLICT, 'idempotency_key_reused', 'This idempotency key was already used for a different request.');
      return this.balanceOf(spaceId, memberUserId);
    }
    const [link] = await this.db
      .select()
      .from(memberReceivableAccounts)
      .where(and(eq(memberReceivableAccounts.spaceId, spaceId), eq(memberReceivableAccounts.userId, memberUserId)));
    if (!link) throw new AppError(HttpStatus.CONFLICT, 'nothing_owed', 'This member owes the household nothing.');
    const [to] = await this.db.select().from(accounts).where(and(eq(accounts.id, input.toAccountId), eq(accounts.spaceId, spaceId)));
    if (!to) return this.privacy.accountNotFound(actor.id, spaceId, input.toAccountId, 'settle_share', HttpStatus.BAD_REQUEST);
    if (!to.moneyKind || to.moneyKind === 'credit_card' || to.archivedAt) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_money', 'A share is paid into cash or a bank account.');
    }
    if (to.visibility !== 'space') throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_shared', 'Pay into an account the whole household shares.');
    const settledOn = input.settledOn ?? today;
    if (settledOn > today) throw new AppError(HttpStatus.BAD_REQUEST, 'date_in_future', 'It was paid today or before.');
    try {
      await this.db.transaction(async (tx) => {
        await tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, link.accountId)).for('update');
        const owed = (await receivableBalances(tx, [link.accountId])).get(link.accountId) ?? 0n;
        if (owed <= 0n) throw new AppError(HttpStatus.CONFLICT, 'nothing_owed', 'This member owes the household nothing.');
        const amount = input.amountMinor ? BigInt(input.amountMinor) : owed;
        if (amount > owed) throw new AppError(HttpStatus.BAD_REQUEST, 'exceeds_owed', 'More than is owed cannot be paid in.', { owedMinor: owed.toString() });
        const [member] = await tx.select({ email: users.email }).from(users).where(eq(users.id, memberUserId));
        const [entry] = await tx
          .insert(journalEntries)
          .values({
            spaceId,
            entryDate: settledOn,
            description: `Parte pagada por ${member!.email}`,
            currency: space.functionalCurrency,
            source: 'manual',
            idempotencyKey: `${idempotencyKey}:share-settle`,
            requestHash,
            actorUserId: actor.id,
            createdAt: this.clock.now(),
          })
          .returning({ id: journalEntries.id });
        await tx.insert(journalLines).values([
          { entryId: entry!.id, lineNo: 1, accountId: to.id, direction: 'debit', amountMinor: amount },
          { entryId: entry!.id, lineNo: 2, accountId: link.accountId, direction: 'credit', amountMinor: amount },
        ]);
        await tx.insert(shareSettlements).values({ spaceId, memberUserId, toAccountId: to.id, amountMinor: amount, settledOn, entryId: entry!.id, actorUserId: actor.id, idempotencyKey, requestHash, createdAt: this.clock.now() });
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        const [winner] = await this.db.select().from(shareSettlements).where(and(eq(shareSettlements.spaceId, spaceId), eq(shareSettlements.idempotencyKey, idempotencyKey)));
        if (winner?.requestHash === requestHash) return this.balanceOf(spaceId, memberUserId);
      }
      throw dbRefusal(err) ?? err;
    }
    return this.balanceOf(spaceId, memberUserId);
  }

  private async balanceOf(spaceId: string, memberUserId: string): Promise<MemberShareBalance> {
    const [member] = await this.db.select({ email: users.email }).from(users).where(eq(users.id, memberUserId));
    const [link] = await this.db
      .select()
      .from(memberReceivableAccounts)
      .where(and(eq(memberReceivableAccounts.spaceId, spaceId), eq(memberReceivableAccounts.userId, memberUserId)));
    const owed = link ? ((await receivableBalances(this.db, [link.accountId])).get(link.accountId) ?? 0n) : 0n;
    const charges = await this.db
      .select({ obligationId: shareCharges.obligationId, payee: obligations.payee, dueOn: shareCharges.dueOn, amountMinor: shareCharges.amountMinor })
      .from(shareCharges)
      .innerJoin(obligations, eq(obligations.id, shareCharges.obligationId))
      .where(and(eq(shareCharges.spaceId, spaceId), eq(shareCharges.memberUserId, memberUserId)))
      .orderBy(asc(shareCharges.dueOn));
    const settlements = await this.db
      .select()
      .from(shareSettlements)
      .where(and(eq(shareSettlements.spaceId, spaceId), eq(shareSettlements.memberUserId, memberUserId)))
      .orderBy(asc(shareSettlements.settledOn));
    return {
      userId: memberUserId,
      email: member?.email ?? '',
      former: !(await isActiveMember(this.db, spaceId, memberUserId)),
      owedMinor: owed.toString(),
      charges: charges.map((c) => ({ ...c, amountMinor: c.amountMinor.toString() })),
      settlements: settlements.map((s) => ({ id: s.id, toAccountId: s.toAccountId, amountMinor: s.amountMinor.toString(), settledOn: s.settledOn })),
    };
  }
}

/** Debits less credits on each receivable account. */
async function receivableBalances(db: Pick<Database, 'select'>, accountIds: string[]): Promise<Map<string, bigint>> {
  const rows = await db
    .select({
      accountId: journalLines.accountId,
      net: sql<string>`(coalesce(sum(${journalLines.amountMinor}) filter (where ${journalLines.direction} = 'debit'), 0) - coalesce(sum(${journalLines.amountMinor}) filter (where ${journalLines.direction} = 'credit'), 0))::text`,
    })
    .from(journalLines)
    .where(inArray(journalLines.accountId, accountIds))
    .groupBy(journalLines.accountId);
  return new Map(rows.map((r) => [r.accountId, BigInt(r.net)]));
}
