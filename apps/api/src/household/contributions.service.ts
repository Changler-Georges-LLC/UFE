import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gte, inArray, lte } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { Privacy } from '../db/privacy';
import { accounts, journalEntries, journalLines, memberContributionAccounts, memberContributions, memberships, User, users } from '../db/schema';
import { AccountsService } from '../ledger/accounts.service';
import { dbRefusal, isUniqueViolation } from '../ledger/ledger.service';
import { SpacesService } from '../spaces/spaces.service';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

export interface ContributionInput {
  /** Who put the money in; the asker when absent. */
  memberUserId?: string;
  /** The household-wide account it went into. */
  toAccountId: string;
  /** The member's own shared account it came from; absent when it came from outside the household's books. */
  fromAccountId?: string;
  amountMinor: string;
  contributedOn?: string;
  note?: string;
}

export interface ContributionView {
  id: string;
  memberUserId: string;
  email: string;
  toAccountId: string;
  fromAccountId: string | null;
  amountMinor: string;
  contributedOn: string;
  note: string | null;
}

export interface ContributionMonth {
  month: string;
  /** Everything members put in during the month — none of it the household's income. */
  totalMinor: string;
  members: { userId: string; email: string; monthMinor: string; allTimeMinor: string }[];
  contributions: ContributionView[];
}

const hash = (parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');

/**
 * US-036 / FR-073: what each member puts into the household. A contribution is a transfer into a
 * household account — from the member's own shared account, or from outside the household's books
 * into "Aportes de <member>" — and is never household income, so the household's income is not
 * confused with any one person's.
 */
@Injectable()
export class ContributionsService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly accountsService: AccountsService,
    private readonly privacy: Privacy,
  ) {}

  async contribute(actor: User, spaceId: string, idempotencyKey: string, input: ContributionInput): Promise<ContributionView> {
    const space = await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    if (space.kind !== 'household') {
      throw new AppError(HttpStatus.CONFLICT, 'household_only', 'Contributions are between members of a household.');
    }
    const today = this.today(space.timezone);
    const memberUserId = input.memberUserId ?? actor.id;
    const requestHash = hash(['contribute', memberUserId, input.toAccountId, input.fromAccountId ?? null, input.amountMinor, input.contributedOn ?? null, input.note ?? null]);
    const [replay] = await this.db
      .select()
      .from(memberContributions)
      .where(and(eq(memberContributions.spaceId, spaceId), eq(memberContributions.idempotencyKey, idempotencyKey)));
    if (replay) {
      if (replay.requestHash !== requestHash) {
        throw new AppError(HttpStatus.CONFLICT, 'idempotency_key_reused', 'This idempotency key was already used for a different request.');
      }
      return (await this.views([replay]))[0]!;
    }
    const [member] = await this.db
      .select({ email: users.email })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(and(eq(memberships.spaceId, spaceId), eq(memberships.userId, memberUserId), eq(memberships.status, 'active')));
    if (!member) throw new AppError(HttpStatus.BAD_REQUEST, 'not_a_member', 'Contributions come from members of this household.');

    const to = await this.account(actor, spaceId, input.toAccountId, 'contribute');
    if (!to.moneyKind || to.moneyKind === 'credit_card' || to.archivedAt) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_money', 'A contribution goes into cash or a bank account.');
    }
    if (to.visibility !== 'space') {
      throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_shared', 'Contribute into an account the whole household shares.');
    }
    let from: typeof to | null = null;
    if (input.fromAccountId) {
      // Only its owner moves money out of a member's account, and the household must see it leave.
      if (memberUserId !== actor.id) {
        throw new AppError(HttpStatus.FORBIDDEN, 'not_account_owner', 'Only a member moves money out of their own account.');
      }
      from = await this.account(actor, spaceId, input.fromAccountId, 'contribute');
      if (from.ownerUserId !== actor.id || !from.moneyKind || from.archivedAt) {
        throw new AppError(HttpStatus.BAD_REQUEST, 'not_own_account', 'A contribution comes from one of your own money accounts.');
      }
      if (from.visibility !== 'space') {
        throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_shared', 'Share this account with the household, or record the contribution as coming from outside it.');
      }
      if (from.id === to.id) throw new AppError(HttpStatus.BAD_REQUEST, 'same_account', 'The money must move between two accounts.');
    }
    const contributedOn = input.contributedOn ?? today;
    if (contributedOn > today) throw new AppError(HttpStatus.BAD_REQUEST, 'date_in_future', 'It was put in today or before.');
    const amount = BigInt(input.amountMinor);

    try {
      await this.db.transaction(async (tx) => {
        const source = from ? from.id : await this.contributionAccount(tx, space, memberUserId, member.email);
        const [entry] = await tx
          .insert(journalEntries)
          .values({
            spaceId,
            entryDate: contributedOn,
            description: `Aporte de ${member.email}`,
            currency: space.functionalCurrency,
            source: 'manual',
            idempotencyKey: `${idempotencyKey}:contribution`,
            requestHash,
            actorUserId: actor.id,
            // Between two money accounts it is a transfer (US-014); from outside, it is the member's equity.
            isTransfer: from !== null,
            createdAt: this.clock.now(),
          })
          .returning({ id: journalEntries.id });
        await tx.insert(journalLines).values([
          { entryId: entry!.id, lineNo: 1, accountId: to.id, direction: 'debit', amountMinor: amount },
          { entryId: entry!.id, lineNo: 2, accountId: source, direction: 'credit', amountMinor: amount },
        ]);
        await tx.insert(memberContributions).values({
          spaceId,
          memberUserId,
          toAccountId: to.id,
          fromAccountId: from?.id ?? null,
          amountMinor: amount,
          contributedOn,
          note: input.note ?? null,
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
          .from(memberContributions)
          .where(and(eq(memberContributions.spaceId, spaceId), eq(memberContributions.idempotencyKey, idempotencyKey)));
        if (winner?.requestHash === requestHash) return (await this.views([winner]))[0]!;
      }
      throw dbRefusal(err) ?? err;
    }
    const [saved] = await this.db
      .select()
      .from(memberContributions)
      .where(and(eq(memberContributions.spaceId, spaceId), eq(memberContributions.idempotencyKey, idempotencyKey)));
    return (await this.views([saved!]))[0]!;
  }

  /** A month of contributions, each member's share of it, and what each has put in all along. */
  async month(userId: string, spaceId: string, month?: string): Promise<ContributionMonth> {
    const space = await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const m = month ?? this.today(space.timezone).slice(0, 7);
    const [y, mo] = m.split('-').map(Number) as [number, number];
    const last = `${m}-${String(new Date(Date.UTC(y, mo, 0)).getUTCDate()).padStart(2, '0')}`;
    const all = await this.db.select().from(memberContributions).where(eq(memberContributions.spaceId, spaceId)).orderBy(asc(memberContributions.contributedOn));
    const inMonth = await this.db
      .select()
      .from(memberContributions)
      .where(and(eq(memberContributions.spaceId, spaceId), gte(memberContributions.contributedOn, `${m}-01`), lte(memberContributions.contributedOn, last)))
      .orderBy(desc(memberContributions.contributedOn), desc(memberContributions.createdAt));
    const views = await this.views(inMonth);
    const emails = new Map((await this.views(all)).map((v) => [v.memberUserId, v.email]));
    const sum = (rows: { amountMinor: bigint }[]) => rows.reduce((s, r) => s + r.amountMinor, 0n);
    const members = [...emails.entries()]
      .map(([id, email]) => ({
        userId: id,
        email,
        monthMinor: sum(inMonth.filter((r) => r.memberUserId === id)).toString(),
        allTimeMinor: sum(all.filter((r) => r.memberUserId === id)).toString(),
      }))
      .sort((a, b) => Number(BigInt(b.monthMinor) - BigInt(a.monthMinor)) || a.email.localeCompare(b.email));
    return { month: m, totalMinor: sum(inMonth).toString(), members, contributions: views };
  }

  // ---------------------------------------------------------------------------------------------

  private async account(actor: User, spaceId: string, accountId: string, action: string) {
    const [row] = await this.db
      .select()
      .from(accounts)
      .where(and(eq(accounts.id, accountId), eq(accounts.spaceId, spaceId)));
    if (!row) return this.privacy.accountNotFound(actor.id, spaceId, accountId, action, HttpStatus.BAD_REQUEST);
    return row;
  }

  /** "Aportes de <member>": the equity a member's outside money becomes, opened the first time. */
  private async contributionAccount(tx: Tx, space: { id: string; functionalCurrency: string }, memberUserId: string, email: string): Promise<string> {
    const [existing] = await tx
      .select()
      .from(memberContributionAccounts)
      .where(and(eq(memberContributionAccounts.spaceId, space.id), eq(memberContributionAccounts.userId, memberUserId)));
    if (existing) return existing.accountId;
    const [group] = await tx
      .select({ id: accounts.id })
      .from(accounts)
      .where(and(eq(accounts.spaceId, space.id), eq(accounts.templateKey, 'group_equity')));
    const [account] = await tx
      .insert(accounts)
      .values({
        spaceId: space.id,
        parentId: group?.id ?? null,
        code: await this.accountsService.nextCode(tx, space.id, '3'),
        type: 'equity',
        name: `Aportes de ${email}`,
        visibility: 'space',
        ownerUserId: memberUserId,
        currency: space.functionalCurrency,
        createdAt: this.clock.now(),
      })
      .returning({ id: accounts.id });
    await tx.insert(memberContributionAccounts).values({ spaceId: space.id, userId: memberUserId, accountId: account!.id, createdAt: this.clock.now() });
    return account!.id;
  }

  private async views(rows: (typeof memberContributions.$inferSelect)[]): Promise<ContributionView[]> {
    if (rows.length === 0) return [];
    const people = await this.db
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(inArray(users.id, [...new Set(rows.map((r) => r.memberUserId))]));
    const email = new Map(people.map((p) => [p.id, p.email]));
    return rows.map((r) => ({
      id: r.id,
      memberUserId: r.memberUserId,
      email: email.get(r.memberUserId) ?? '',
      toAccountId: r.toAccountId,
      fromAccountId: r.fromAccountId,
      amountMinor: r.amountMinor.toString(),
      contributedOn: r.contributedOn,
      note: r.note,
    }));
  }

  private today(timezone: string): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(this.clock.now());
  }
}
