import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { Privacy } from '../db/privacy';
import {
  accounts,
  journalEntries,
  journalLines,
  memberAdvances,
  memberPayableAccounts,
  memberReimbursements,
  User,
  users,
} from '../db/schema';
import { AccountsService } from '../ledger/accounts.service';
import { dbRefusal, isUniqueViolation } from '../ledger/ledger.service';
import { SpacesService } from '../spaces/spaces.service';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

export interface AdvanceInput {
  categoryAccountId: string;
  amountMinor: string;
  description: string;
  paidOn?: string;
}

export interface ReimburseInput {
  fromAccountId: string;
  /** Defaults to everything still owed. */
  amountMinor?: string;
  settledOn?: string;
}

export interface MemberBalance {
  userId: string;
  email: string;
  /** What the household still owes this member: the balance of their payable account. */
  owedMinor: string;
  advances: { id: string; description: string; categoryAccountId: string; amountMinor: string; paidOn: string; entryId: string }[];
  reimbursements: { id: string; fromAccountId: string; amountMinor: string; settledOn: string; entryId: string }[];
}

const hash = (parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');

/**
 * US-035 / FR-074, FR-075. A member who pays a household bill with their own money is owed it back:
 * the bill is the household's expense, and the household carries a payable to that member — the
 * member has no expense. Paying them back moves household money and clears the payable; it is
 * income to nobody.
 */
@Injectable()
export class AdvancesService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly accountsService: AccountsService,
    private readonly privacy: Privacy,
  ) {}

  /** AC-07.3: I paid this household bill myself. Dr the household's category · Cr what it owes me. */
  async advance(actor: User, spaceId: string, idempotencyKey: string, input: AdvanceInput): Promise<MemberBalance> {
    const space = await this.household(actor.id, spaceId);
    const today = this.today(space.timezone);
    const requestHash = hash(['advance', input.categoryAccountId, input.amountMinor, input.description, input.paidOn ?? null]);
    const [replay] = await this.db
      .select()
      .from(memberAdvances)
      .where(and(eq(memberAdvances.spaceId, spaceId), eq(memberAdvances.idempotencyKey, idempotencyKey)));
    if (replay) {
      if (replay.requestHash !== requestHash) throw reused();
      return this.balanceOf(spaceId, replay.memberUserId);
    }
    const [category] = await this.db
      .select()
      .from(accounts)
      .where(and(eq(accounts.id, input.categoryAccountId), eq(accounts.spaceId, spaceId)));
    if (!category) return this.privacy.accountNotFound(actor.id, spaceId, input.categoryAccountId, 'advance', HttpStatus.BAD_REQUEST);
    if (category.type !== 'expense' || category.isGroup || category.archivedAt) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'not_expense_category', 'A household bill goes to one of the household’s spending categories.');
    }
    const paidOn = input.paidOn ?? today;
    if (paidOn > today) throw new AppError(HttpStatus.BAD_REQUEST, 'date_in_future', 'It was paid today or before.');
    try {
      await this.db.transaction(async (tx) => {
        const payable = await this.payableAccount(tx, space, actor);
        const [entry] = await tx
          .insert(journalEntries)
          .values({
            spaceId,
            entryDate: paidOn,
            description: `${input.description} · pagó ${actor.email}`,
            currency: space.functionalCurrency,
            source: 'manual',
            idempotencyKey: `${idempotencyKey}:advance`,
            requestHash,
            actorUserId: actor.id,
            createdAt: this.clock.now(),
          })
          .returning({ id: journalEntries.id });
        const amount = BigInt(input.amountMinor);
        await tx.insert(journalLines).values([
          { entryId: entry!.id, lineNo: 1, accountId: category.id, direction: 'debit', amountMinor: amount },
          { entryId: entry!.id, lineNo: 2, accountId: payable, direction: 'credit', amountMinor: amount },
        ]);
        await tx.insert(memberAdvances).values({
          spaceId,
          memberUserId: actor.id,
          categoryAccountId: category.id,
          description: input.description,
          amountMinor: amount,
          paidOn,
          entryId: entry!.id,
          actorUserId: actor.id,
          idempotencyKey,
          requestHash,
          createdAt: this.clock.now(),
        });
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        const [winner] = await this.db
          .select()
          .from(memberAdvances)
          .where(and(eq(memberAdvances.spaceId, spaceId), eq(memberAdvances.idempotencyKey, idempotencyKey)));
        if (winner?.requestHash === requestHash) return this.balanceOf(spaceId, actor.id);
      }
      throw dbRefusal(err) ?? err;
    }
    return this.balanceOf(spaceId, actor.id);
  }

  /**
   * AC-07.4: the household pays a member back from one of its household-wide accounts. Dr the
   * payable · Cr household money. Never more than is owed.
   */
  async reimburse(actor: User, spaceId: string, memberUserId: string, idempotencyKey: string, input: ReimburseInput): Promise<MemberBalance> {
    const space = await this.household(actor.id, spaceId);
    const today = this.today(space.timezone);
    const requestHash = hash(['reimburse', memberUserId, input.fromAccountId, input.amountMinor ?? null, input.settledOn ?? null]);
    const [replay] = await this.db
      .select()
      .from(memberReimbursements)
      .where(and(eq(memberReimbursements.spaceId, spaceId), eq(memberReimbursements.idempotencyKey, idempotencyKey)));
    if (replay) {
      if (replay.requestHash !== requestHash) throw reused();
      return this.balanceOf(spaceId, memberUserId);
    }
    const [link] = await this.db
      .select()
      .from(memberPayableAccounts)
      .where(and(eq(memberPayableAccounts.spaceId, spaceId), eq(memberPayableAccounts.userId, memberUserId)));
    if (!link) throw new AppError(HttpStatus.CONFLICT, 'nothing_owed', 'The household owes this member nothing.');
    const [from] = await this.db
      .select()
      .from(accounts)
      .where(and(eq(accounts.id, input.fromAccountId), eq(accounts.spaceId, spaceId)));
    if (!from) return this.privacy.accountNotFound(actor.id, spaceId, input.fromAccountId, 'reimburse', HttpStatus.BAD_REQUEST);
    if (!from.moneyKind || from.archivedAt) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_money', 'Money moves through cash, a bank or a card.');
    }
    // The household pays from what is the household's: a private account would hide the payment from it.
    if (from.visibility !== 'space') {
      throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_shared', 'Pay back from an account the whole household shares.');
    }
    const settledOn = input.settledOn ?? today;
    if (settledOn > today) throw new AppError(HttpStatus.BAD_REQUEST, 'date_in_future', 'It was paid today or before.');
    try {
      await this.db.transaction(async (tx) => {
        // Locking the payable serialises repayments, so two can never both take the last of it.
        await tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, link.accountId)).for('update');
        const owed = (await owedOn(tx, [link.accountId])).get(link.accountId) ?? 0n;
        if (owed <= 0n) throw new AppError(HttpStatus.CONFLICT, 'nothing_owed', 'The household owes this member nothing.');
        const amount = input.amountMinor ? BigInt(input.amountMinor) : owed;
        if (amount > owed) {
          throw new AppError(HttpStatus.BAD_REQUEST, 'exceeds_owed', 'More than is owed cannot be paid back.', { owedMinor: owed.toString() });
        }
        const [member] = await tx.select({ email: users.email }).from(users).where(eq(users.id, memberUserId));
        const [entry] = await tx
          .insert(journalEntries)
          .values({
            spaceId,
            entryDate: settledOn,
            description: `Reembolso a ${member!.email}`,
            currency: space.functionalCurrency,
            source: 'manual',
            idempotencyKey: `${idempotencyKey}:reimburse`,
            requestHash,
            actorUserId: actor.id,
            createdAt: this.clock.now(),
          })
          .returning({ id: journalEntries.id });
        await tx.insert(journalLines).values([
          { entryId: entry!.id, lineNo: 1, accountId: link.accountId, direction: 'debit', amountMinor: amount },
          { entryId: entry!.id, lineNo: 2, accountId: from.id, direction: 'credit', amountMinor: amount },
        ]);
        await tx.insert(memberReimbursements).values({
          spaceId,
          memberUserId,
          fromAccountId: from.id,
          amountMinor: amount,
          settledOn,
          entryId: entry!.id,
          actorUserId: actor.id,
          idempotencyKey,
          requestHash,
          createdAt: this.clock.now(),
        });
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        const [winner] = await this.db
          .select()
          .from(memberReimbursements)
          .where(and(eq(memberReimbursements.spaceId, spaceId), eq(memberReimbursements.idempotencyKey, idempotencyKey)));
        if (winner?.requestHash === requestHash) return this.balanceOf(spaceId, memberUserId);
      }
      throw dbRefusal(err) ?? err;
    }
    return this.balanceOf(spaceId, memberUserId);
  }

  /** What the household owes each member who has paid for it, with how it came about. */
  async list(userId: string, spaceId: string): Promise<MemberBalance[]> {
    await this.household(userId, spaceId, 'ledger.read');
    const links = await this.db.select().from(memberPayableAccounts).where(eq(memberPayableAccounts.spaceId, spaceId));
    const out: MemberBalance[] = [];
    for (const link of links) out.push(await this.balanceOf(spaceId, link.userId));
    return out.sort((a, b) => Number(BigInt(b.owedMinor) - BigInt(a.owedMinor)) || a.email.localeCompare(b.email));
  }

  // ---------------------------------------------------------------------------------------------

  private async household(userId: string, spaceId: string, action: 'ledger.post' | 'ledger.read' = 'ledger.post') {
    const space = await this.spaces.requirePermission(userId, spaceId, action);
    if (space.kind !== 'household') {
      throw new AppError(HttpStatus.CONFLICT, 'household_only', 'Paying for the household is between members of a household.');
    }
    return space;
  }

  /** The member's payable account in this household, opened the first time they pay for it. */
  private async payableAccount(tx: Tx, space: { id: string; functionalCurrency: string }, member: User): Promise<string> {
    const [existing] = await tx
      .select()
      .from(memberPayableAccounts)
      .where(and(eq(memberPayableAccounts.spaceId, space.id), eq(memberPayableAccounts.userId, member.id)));
    if (existing) return existing.accountId;
    const [group] = await tx
      .select({ id: accounts.id })
      .from(accounts)
      .where(and(eq(accounts.spaceId, space.id), eq(accounts.templateKey, 'group_liability')));
    const [account] = await tx
      .insert(accounts)
      .values({
        spaceId: space.id,
        parentId: group?.id ?? null,
        code: await this.accountsService.nextCode(tx, space.id, '2'),
        type: 'liability',
        name: `Debemos a ${member.email}`,
        visibility: 'space',
        ownerUserId: member.id,
        currency: space.functionalCurrency,
        createdAt: this.clock.now(),
      })
      .returning({ id: accounts.id });
    await tx.insert(memberPayableAccounts).values({ spaceId: space.id, userId: member.id, accountId: account!.id, createdAt: this.clock.now() });
    return account!.id;
  }

  private async balanceOf(spaceId: string, memberUserId: string): Promise<MemberBalance> {
    const [member] = await this.db.select({ email: users.email }).from(users).where(eq(users.id, memberUserId));
    const [link] = await this.db
      .select()
      .from(memberPayableAccounts)
      .where(and(eq(memberPayableAccounts.spaceId, spaceId), eq(memberPayableAccounts.userId, memberUserId)));
    const owed = link ? ((await owedOn(this.db, [link.accountId])).get(link.accountId) ?? 0n) : 0n;
    const [advances, reimbursements] = await Promise.all([
      this.db
        .select()
        .from(memberAdvances)
        .where(and(eq(memberAdvances.spaceId, spaceId), eq(memberAdvances.memberUserId, memberUserId)))
        .orderBy(asc(memberAdvances.paidOn), asc(memberAdvances.createdAt)),
      this.db
        .select()
        .from(memberReimbursements)
        .where(and(eq(memberReimbursements.spaceId, spaceId), eq(memberReimbursements.memberUserId, memberUserId)))
        .orderBy(asc(memberReimbursements.settledOn), asc(memberReimbursements.createdAt)),
    ]);
    return {
      userId: memberUserId,
      email: member?.email ?? '',
      owedMinor: owed.toString(),
      advances: advances.map((a) => ({ id: a.id, description: a.description, categoryAccountId: a.categoryAccountId, amountMinor: a.amountMinor.toString(), paidOn: a.paidOn, entryId: a.entryId })),
      reimbursements: reimbursements.map((r) => ({ id: r.id, fromAccountId: r.fromAccountId, amountMinor: r.amountMinor.toString(), settledOn: r.settledOn, entryId: r.entryId })),
    };
  }

  private today(timezone: string): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(this.clock.now());
  }
}

/** What each payable account is owed: credits less debits. */
async function owedOn(db: Pick<Database, 'select'>, accountIds: string[]): Promise<Map<string, bigint>> {
  if (accountIds.length === 0) return new Map();
  const rows = await db
    .select({
      accountId: journalLines.accountId,
      net: sql<string>`(coalesce(sum(${journalLines.amountMinor}) filter (where ${journalLines.direction} = 'credit'), 0) - coalesce(sum(${journalLines.amountMinor}) filter (where ${journalLines.direction} = 'debit'), 0))::text`,
    })
    .from(journalLines)
    .where(inArray(journalLines.accountId, accountIds))
    .groupBy(journalLines.accountId);
  return new Map(rows.map((r) => [r.accountId, BigInt(r.net)]));
}

const reused = () => new AppError(HttpStatus.CONFLICT, 'idempotency_key_reused', 'This idempotency key was already used for a different request.');

