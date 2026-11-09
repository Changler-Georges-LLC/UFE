import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, like, ne } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { Account, accounts, accountShares, AccountVisibility, journalEntries, journalLines, memberships, MoneyKind, User, users } from '../db/schema';
import { SpacesService } from '../spaces/spaces.service';
import { convertMinor, parseRate, SUPPORTED_CURRENCIES } from '@ufe/shared';
import { REQUIRED_CATEGORY_KEYS } from './chart-templates';
import { initialVisibility } from './chart';
import { Privacy } from '../db/privacy';

export interface CreateAccountInput {
  kind: MoneyKind;
  name: string;
  institution?: string;
  currency?: string;
  /** What is in the account (or owed on a card) when you start, in minor units. */
  openingBalanceMinor?: string;
  openingDate?: string;
  /** FR-024: for an account in another currency, the rate its opening balance converts at, and its source. */
  openingRate?: string;
  openingRateSource?: string;
}

/** FR-024: money a business may hold in another currency — accounts, cash and savings, not cards. */
const FOREIGN_KINDS: ReadonlySet<MoneyKind> = new Set(['bank', 'cash', 'savings']);

/** The equity account an opening balance is set against, by space kind's chart. */
const OPENING_EQUITY_KEYS = ['opening_balance', 'owner_capital'];

@Injectable()
export class AccountsService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly privacy: Privacy,
  ) {}

  /**
   * US-013 / FR-025, FR-026. Creates a money account and, in the same transaction, the entry that
   * gives it its opening balance, so even the first figure comes from the ledger (rule 5).
   */
  async create(actor: User, spaceId: string, creationKey: string, input: CreateAccountInput): Promise<Account> {
    // US-033: in a household every member who records may add their own money — it is private to them.
    const kind = await this.spaces.kindOf(spaceId);
    const space = await this.spaces.requirePermission(actor.id, spaceId, kind === 'household' ? 'ledger.post' : 'ledger.accounts');

    const [replay] = await this.db
      .select()
      .from(accounts)
      .where(and(eq(accounts.spaceId, spaceId), eq(accounts.creationKey, creationKey)));
    if (replay) return replay;

    const currency = input.currency ?? space.functionalCurrency;
    const foreign = currency !== space.functionalCurrency;
    // FR-024: a business may hold money in another currency; everything else reports in the space's own.
    if (foreign && (space.kind !== 'business' || !FOREIGN_KINDS.has(input.kind) || !(SUPPORTED_CURRENCIES as readonly string[]).includes(currency))) {
      throw new AppError(
        HttpStatus.BAD_REQUEST,
        'currency_not_supported',
        `A business can hold a bank, cash or savings account in ${SUPPORTED_CURRENCIES.join(', ')}; this one stays in ${space.functionalCurrency}.`,
      );
    }

    const type = input.kind === 'credit_card' ? 'liability' : 'asset';
    const chart = await this.db
      .select()
      .from(accounts)
      .where(and(eq(accounts.spaceId, spaceId), inArray(accounts.templateKey, [`group_${type}`, ...OPENING_EQUITY_KEYS])));
    const group = chart.find((a) => a.templateKey === `group_${type}`);
    const equity = OPENING_EQUITY_KEYS.map((k) => chart.find((a) => a.templateKey === k)).find(Boolean);
    if (!group || !equity) throw new Error(`space ${spaceId} chart is missing its ${type} group or opening equity`);

    const opening = BigInt(input.openingBalanceMinor ?? '0');
    if (foreign && opening > 0n && (!input.openingRate || parseRate(input.openingRate) === null || !input.openingRateSource?.trim())) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'fx_rate_required', 'Say the rate the opening balance converts at, and where it came from.', { currency });
    }
    // The ledger is in the space's currency; a foreign opening balance enters at its rate and keeps its foreign amount.
    const openingFunctional = foreign && opening > 0n ? convertMinor(opening, input.openingRate!) : opening;
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(this.clock.now());
    const openingDate = input.openingDate ?? today;

    try {
      return await this.db.transaction(async (tx) => {
        const now = this.clock.now();
        const [account] = await tx
          .insert(accounts)
          .values({
            spaceId,
            parentId: group.id,
            code: await this.nextCode(tx, spaceId, type === 'asset' ? '1' : '2'),
            type,
            name: input.name,
            institution: input.institution ?? null,
            moneyKind: input.kind,
            visibility: initialVisibility(space.kind, input.kind),
            ownerUserId: actor.id,
            creationKey,
            currency,
            createdAt: now,
          })
          .returning();

        if (opening > 0n) {
          const [entry] = await tx
            .insert(journalEntries)
            .values({
              spaceId,
              entryDate: openingDate,
              description: `Saldo inicial: ${input.name}`,
              currency: space.functionalCurrency,
              source: 'manual',
              transactionCurrency: foreign ? currency : null,
              fxRate: foreign ? input.openingRate! : null,
              rateSource: foreign ? input.openingRateSource!.trim() : null,
              idempotencyKey: `${creationKey}:opening`,
              requestHash: 'opening-balance',
              actorUserId: actor.id,
              createdAt: now,
            })
            .returning({ id: journalEntries.id });
          // What you have is debited; what you owe on a card is credited. Equity takes the other side.
          const accountSide = type === 'asset' ? 'debit' : 'credit';
          await tx.insert(journalLines).values([
            { entryId: entry!.id, lineNo: 1, accountId: account!.id, direction: accountSide, amountMinor: openingFunctional, foreignAmountMinor: foreign ? opening : null },
            {
              entryId: entry!.id,
              lineNo: 2,
              accountId: equity.id,
              direction: accountSide === 'debit' ? 'credit' : 'debit',
              amountMinor: openingFunctional,
            },
          ]);
        }
        return account!;
      });
    } catch (err) {
      // A retry that raced the first request answers like a replay.
      const [winner] = await this.db
        .select()
        .from(accounts)
        .where(and(eq(accounts.spaceId, spaceId), eq(accounts.creationKey, creationKey)));
      if (winner) return winner;
      throw err;
    }
  }

  /**
   * FR-022: an account is archived, never deleted. Its history is unchanged and still drills down;
   * it simply stops accepting new entries (the database refuses them).
   */
  async setArchived(actor: User, spaceId: string, accountId: string, archived: boolean): Promise<Account> {
    await this.spaces.requirePermission(actor.id, spaceId, 'ledger.accounts');
    const [account] = await this.db
      .select()
      .from(accounts)
      .where(and(eq(accounts.id, accountId), eq(accounts.spaceId, spaceId)));
    if (!account) return this.privacy.accountNotFound(actor.id, spaceId, accountId, archived ? 'archive' : 'unarchive');
    if (account.isGroup) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'account_is_group', 'A group of accounts cannot be archived.');
    }
    if (archived && account.templateKey && REQUIRED_CATEGORY_KEYS.has(account.templateKey)) {
      throw new AppError(HttpStatus.CONFLICT, 'category_required', 'UFE posts to this category on its own; it can be renamed, not archived.');
    }
    if (!archived && account.mergedIntoId) {
      throw new AppError(HttpStatus.CONFLICT, 'account_merged', 'This category was merged into another and stays archived.');
    }
    const [updated] = await this.db
      .update(accounts)
      .set({ archivedAt: archived ? (account.archivedAt ?? this.clock.now()) : null })
      .where(eq(accounts.id, accountId))
      .returning();
    return updated!;
  }

  /**
   * US-034 / FR-070: who sees one of my accounts — only me, the members I name, or the whole household.
   * Only its owner decides; the space's owner and administrators cannot, as they cannot read it. A
   * household figure counts an account only once it is household-wide (FR-072).
   */
  async setSharing(
    actor: User,
    spaceId: string,
    accountId: string,
    input: { visibility: AccountVisibility; memberIds?: string[] },
  ): Promise<{ visibility: AccountVisibility; memberIds: string[] }> {
    const space = await this.spaces.requirePermission(actor.id, spaceId, 'ledger.read');
    if (space.kind !== 'household') {
      throw new AppError(HttpStatus.CONFLICT, 'sharing_household_only', 'Accounts are shared between members of a household.');
    }
    const [account] = await this.db
      .select()
      .from(accounts)
      .where(and(eq(accounts.id, accountId), eq(accounts.spaceId, spaceId)));
    if (!account) return this.privacy.accountNotFound(actor.id, spaceId, accountId, 'share');
    if (!account.moneyKind || account.isGroup) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'not_money_account', 'Only an account where money is kept is shared.');
    }
    if (account.ownerUserId !== actor.id) {
      throw new AppError(HttpStatus.FORBIDDEN, 'not_account_owner', 'Only whoever added this account decides who sees it.');
    }
    const memberIds = input.visibility === 'selected' ? [...new Set(input.memberIds ?? [])].filter((id) => id !== actor.id) : [];
    if (input.visibility === 'selected') {
      if (memberIds.length === 0) throw new AppError(HttpStatus.BAD_REQUEST, 'members_required', 'Name at least one member to share with.');
      const found = await this.db
        .select({ userId: memberships.userId })
        .from(memberships)
        .where(and(eq(memberships.spaceId, spaceId), eq(memberships.status, 'active'), inArray(memberships.userId, memberIds)));
      const known = new Set(found.map((m) => m.userId));
      const missing = memberIds.filter((id) => !known.has(id));
      if (missing.length > 0) throw new AppError(HttpStatus.BAD_REQUEST, 'not_a_member', 'Share only with members of this household.', { userIds: missing });
    }
    await this.db.transaction(async (tx) => {
      await tx.delete(accountShares).where(eq(accountShares.accountId, account.id));
      if (memberIds.length > 0) {
        await tx
          .insert(accountShares)
          .values(memberIds.map((userId) => ({ accountId: account.id, userId, sharedByUserId: actor.id, createdAt: this.clock.now() })));
      }
      await tx.update(accounts).set({ visibility: input.visibility }).where(eq(accounts.id, account.id));
    });
    return { visibility: input.visibility, memberIds };
  }

  /** US-034: the other members of a household one may share an account with. */
  async shareCandidates(userId: string, spaceId: string): Promise<{ userId: string; email: string }[]> {
    const space = await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    if (space.kind !== 'household') return [];
    return this.db
      .select({ userId: users.id, email: users.email })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(and(eq(memberships.spaceId, spaceId), eq(memberships.status, 'active'), ne(memberships.userId, userId)))
      .orderBy(asc(memberships.createdAt));
  }

  /** The next free code in a group: 1500, 1510, … (2500 for cards, 4910 / 5960 for categories), after the template's codes. */
  async nextCode(tx: Pick<Database, 'select'>, spaceId: string, prefix: '1' | '2' | '3' | '4' | '5'): Promise<string> {
    const rows = await tx
      .select({ code: accounts.code })
      .from(accounts)
      .where(and(eq(accounts.spaceId, spaceId), like(accounts.code, `${prefix}___`)));
    const used = rows.map((r) => Number(r.code)).filter(Number.isFinite);
    const first = Number(`${prefix}500`);
    const highest = Math.max(first - 10, ...used.filter((c) => c >= first));
    const next = highest + 10;
    if (next > Number(`${prefix}990`)) {
      throw new AppError(HttpStatus.CONFLICT, 'too_many_accounts', 'This group has no free account codes left.');
    }
    return String(next);
  }
}
