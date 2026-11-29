import { createHash } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { convertMinor, parseRate } from '@ufe/shared';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { Account, accounts, accountShares, AccountType, AccountVisibility, journalEntries, JournalEntry, journalLines, lineDimensions, MoneyKind, ReversalReason, spaces, SpaceKind, User } from '../db/schema';
import { SpacesService } from '../spaces/spaces.service';
import { REQUIRED_CATEGORY_KEYS } from './chart-templates';
import { RequestDb } from '../db/request-db';
import { Privacy } from '../db/privacy';

export interface AccountView {
  id: string;
  parentId: string | null;
  code: string;
  type: AccountType;
  templateKey: string | null;
  name: string | null;
  isGroup: boolean;
  moneyKind: MoneyKind | null;
  institution: string | null;
  visibility: AccountVisibility;
  /** US-033: whose account it is; a private one is shown to this member only. */
  ownerUserId: string | null;
  /** US-034: for an account of the asker's, the members it is shared with by name; otherwise null. */
  sharedWith: string[] | null;
  archived: boolean;
  /** DEV-027: the category this one was merged into; its own lines stay as posted. */
  mergedIntoId: string | null;
  /** DEV-027: a category the product posts to on its own; it cannot be archived or merged away. */
  required: boolean;
  /** FR-019: the sum of the account's lines, on its normal side, in minor units. Never stored. */
  balanceMinor: string;
  /** FR-026: the currency the account is held in. */
  currency: string;
  /** FR-024: for an account held in another currency, its balance in that currency; null otherwise. */
  foreignBalanceMinor: string | null;
}

export interface LineInput {
  accountId: string;
  direction: 'debit' | 'credit';
  amountMinor: string;
  /** FR-024: on a line of an account held in another currency, the amount in that currency. */
  foreignAmountMinor?: string;
}

/** FR-024: the currency an entry was made in, the rate it was converted at and where the rate came from. */
export interface FxInput {
  currency: string;
  rate: string;
  rateSource: string;
}

export interface EntryInput {
  date: string;
  description: string;
  lines: LineInput[];
  fx?: FxInput;
  /** US-121 / FR-279: the cost centre and project its income and expense lines belong to. */
  dimensions?: { costCentreId?: string; projectId?: string };
}

export interface TransferInput {
  fromAccountId: string;
  toAccountId: string;
  amountMinor: string;
  date: string;
  description?: string;
}

export interface ReversalInput {
  reason: ReversalReason;
  note?: string;
  /** Defaults to today in the space's time zone; never before the original's date. */
  date?: string;
}

export interface EntryView {
  id: string;
  date: string;
  description: string;
  currency: string;
  source: JournalEntry['source'];
  actorUserId: string;
  createdAt: string;
  /** Set on a reversal: the entry it cancels, and why. */
  reversesEntryId: string | null;
  reversalReason: ReversalReason | null;
  reversalNote: string | null;
  /** Set on an entry that has been reversed: the entry that cancels it (FR-017). */
  reversedByEntryId: string | null;
  /** FR-027: a move between the space's own money accounts. */
  isTransfer: boolean;
  /** FR-024, AC-02.8: the transaction currency, kept on the entry; reports use the functional amounts. */
  fx: FxInput | null;
  /** US-121: the cost centre and project its income and expense lines are in; null when none. */
  dimensions: { costCentreId: string | null; projectId: string | null };
  /** `foreignAmountMinor` appears only on a line of an account held in another currency. */
  lines: { lineNo: number; accountId: string; direction: 'debit' | 'credit'; amountMinor: string; foreignAmountMinor?: string }[];
}

/** Assets and expenses grow with debits; the others grow with credits. */
const DEBIT_NORMAL: ReadonlySet<AccountType> = new Set(['asset', 'expense']);

/** SQLSTATEs raised by the ledger triggers in migration 0005, mapped to the typed errors. */
const DB_REFUSALS: Record<string, { status: HttpStatus; code: string; message: string }> = {
  UF001: { status: HttpStatus.BAD_REQUEST, code: 'entry_unbalanced', message: 'Debits must equal credits.' },
  UF002: { status: HttpStatus.CONFLICT, code: 'entry_immutable', message: 'Journal entries cannot be changed.' },
  UF003: { status: HttpStatus.BAD_REQUEST, code: 'account_not_in_space', message: 'Account belongs to another space.' },
  UF004: { status: HttpStatus.BAD_REQUEST, code: 'account_not_postable', message: 'This account cannot receive entries.' },
  UF005: { status: HttpStatus.BAD_REQUEST, code: 'currency_mismatch', message: 'Entry currency differs from the space.' },
  UF006: { status: HttpStatus.BAD_REQUEST, code: 'reversal_invalid', message: 'A reversal must mirror its entry exactly.' },
  UF007: {
    status: HttpStatus.BAD_REQUEST,
    code: 'transfer_invalid',
    message: 'A transfer moves money between two different money accounts.',
  },
  UF008: { status: HttpStatus.BAD_REQUEST, code: 'payslip_mismatch', message: 'The deductions do not add up to the payslip.' },
  UF009: { status: HttpStatus.BAD_REQUEST, code: 'split_mismatch', message: 'The parts do not sum to the total.' },
  UF010: { status: HttpStatus.BAD_REQUEST, code: 'split_mismatch', message: 'The refund lines do not sum to the refund.' },
  UF021: { status: HttpStatus.BAD_REQUEST, code: 'dimension_invalid', message: 'That cost centre or project is not one of this business’s, or not of that kind.' },
  UF019: { status: HttpStatus.BAD_REQUEST, code: 'foreign_amount_required', message: 'This account is held in another currency: record its movement with the rate and the foreign amount.' },
  UF014: { status: HttpStatus.CONFLICT, code: 'period_locked', message: 'That date falls in a closed period; post a correction in the open period instead.' },
  UF011: {
    status: HttpStatus.CONFLICT,
    code: 'category_has_entries',
    message: 'This account holds entries and cannot be deleted; archive it instead.',
  },
};

const isOneReversalViolation = (err: unknown): boolean => {
  const e = err as { constraint?: string; cause?: { constraint?: string } };
  return (e?.constraint ?? e?.cause?.constraint) === 'journal_entries_one_reversal';
};

export function dbRefusal(err: unknown): AppError | null {
  const code = (err as { code?: string; cause?: { code?: string } })?.code ?? (err as { cause?: { code?: string } })?.cause?.code;
  const refusal = code ? DB_REFUSALS[code] : undefined;
  if (!refusal) return null;
  if (code === 'UF014') {
    const e = err as { detail?: string; cause?: { detail?: string } };
    return new AppError(refusal.status, refusal.code, refusal.message, { lockedThrough: e.detail ?? e.cause?.detail ?? null });
  }
  return new AppError(refusal.status, refusal.code, refusal.message);
}

function transferHash(input: TransferInput): string {
  return createHash('sha256')
    .update(
      JSON.stringify(['transfer', input.fromAccountId, input.toAccountId, input.amountMinor, input.date, input.description ?? null]),
    )
    .digest('hex');
}

/** Fingerprints what the client sent, so retrying tomorrow with the same body still replays. */
function reversalHash(entryId: string, input: ReversalInput): string {
  return createHash('sha256')
    .update(JSON.stringify(['reversal', entryId, input.reason, input.note ?? null, input.date ?? null]))
    .digest('hex');
}

export function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code === '23505' || e?.cause?.code === '23505';
}

/** Order-independent fingerprint of a request, so a replay matches however the JSON was written. */
function requestHash(input: EntryInput): string {
  const canonical = JSON.stringify([
    input.date,
    input.description,
    input.lines.map((l) => (l.foreignAmountMinor === undefined ? [l.accountId, l.direction, l.amountMinor] : [l.accountId, l.direction, l.amountMinor, l.foreignAmountMinor])),
    // Only an entry in another currency carries this, so every earlier fingerprint is unchanged.
    ...(input.fx ? [[input.fx.currency, input.fx.rate, input.fx.rateSource]] : []),
    ...(input.dimensions ? [['dimensions', input.dimensions.costCentreId ?? null, input.dimensions.projectId ?? null]] : []),
  ]);
  return createHash('sha256').update(canonical).digest('hex');
}

/**
 * US-046 / FR-091, FR-092: in a business, receivables and payables move only with an invoice or a
 * bill, so each always equals its open items. A hand-written line to either would break that. US-047:
 * inventory likewise moves only with stock.
 */
const CONTROL_KEYS: ReadonlySet<string> = new Set(['receivables', 'payables', 'inventory', 'fixed_assets', 'accumulated_depreciation', 'prepaid_expenses', 'accrued_liabilities', 'deferred_income']);
/**
 * US-118: fixed assets and their accumulated depreciation likewise move only through the asset register.
 * US-119: prepaid expenses, accrued liabilities and deferred income only through their schedules.
 */
export const isControlAccount = (a: Account): boolean => CONTROL_KEYS.has(a.templateKey ?? '');
export const controlAccountRefusal = (accountId: string) =>
  new AppError(HttpStatus.BAD_REQUEST, 'control_account', 'Receivables, payables, inventory, fixed assets, accruals and deferrals move only through invoices, bills, stock, the asset register and their schedules.', {
    accountId,
  });

@Injectable()
export class LedgerService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly requestDb: RequestDb,
    private readonly privacy: Privacy,
  ) {}

  async listAccounts(userId: string, spaceId: string): Promise<AccountView[]> {
    const space = await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const query = () =>
      this.db
        .select({
          account: accounts,
          debits: sql<string>`coalesce(sum(${journalLines.amountMinor}) filter (where ${journalLines.direction} = 'debit'), 0)::text`,
          credits: sql<string>`coalesce(sum(${journalLines.amountMinor}) filter (where ${journalLines.direction} = 'credit'), 0)::text`,
          foreignNet: sql<string>`coalesce(sum(case when ${journalLines.direction} = 'debit' then ${journalLines.foreignAmountMinor} else -${journalLines.foreignAmountMinor} end), 0)::text`,
        })
        .from(accounts)
        .leftJoin(journalLines, eq(journalLines.accountId, accounts.id))
        .where(eq(accounts.spaceId, spaceId))
        .groupBy(accounts.id)
        .orderBy(asc(accounts.code));
    // Row-level security returns only what the asker may read: the space's accounts and their own
    // private ones (US-033).
    const rows = await query();
    const isPrivate = (a: { visibility: string }) => space.kind !== 'personal' && a.visibility !== 'space';
    const net = (r: { debits: string; credits: string }) => BigInt(r.debits) - BigInt(r.credits);
    // FR-072: in a shared space every shared figure is the household's — the asker's own private
    // entries do not move it. Their private accounts keep their own balances, and roll into nothing.
    const shared = rows.some(({ account }) => isPrivate(account))
      ? new Map((await this.requestDb.asHousehold(query)).map((r) => [r.account.id, net(r)]))
      : null;
    const own = new Map(rows.map((r) => [r.account.id, isPrivate(r.account) ? net(r) : (shared?.get(r.account.id) ?? net(r))]));
    // A group's figure is the sum of its descendants (same type, so the sides agree); the
    // drill-down of a group covers the same descendants (US-012).
    const mineIds = rows.filter(({ account }) => account.ownerUserId === userId && account.moneyKind).map(({ account }) => account.id);
    const shares =
      mineIds.length === 0
        ? []
        : await this.db.select({ accountId: accountShares.accountId, userId: accountShares.userId }).from(accountShares).where(inArray(accountShares.accountId, mineIds));
    const parentOf = new Map(rows.map(({ account }) => [account.id, account.parentId]));
    const rolled = new Map(own);
    for (const { account } of rows) {
      if (isPrivate(account)) continue;
      const value = own.get(account.id)!;
      let parent = parentOf.get(account.id);
      while (parent) {
        rolled.set(parent, (rolled.get(parent) ?? 0n) + value);
        parent = parentOf.get(parent);
      }
    }
    const foreignNet = new Map(rows.map((r) => [r.account.id, BigInt(r.foreignNet)]));
    return rows.map(({ account }) => {
      const net = rolled.get(account.id) ?? 0n;
      const fx = foreignNet.get(account.id) ?? 0n;
      return {
        id: account.id,
        parentId: account.parentId,
        code: account.code,
        type: account.type,
        templateKey: account.templateKey,
        name: account.name,
        isGroup: account.isGroup,
        moneyKind: account.moneyKind,
        institution: account.institution,
        visibility: account.visibility,
        ownerUserId: account.ownerUserId,
        sharedWith: mineIds.includes(account.id) ? shares.filter((x) => x.accountId === account.id).map((x) => x.userId) : null,
        archived: account.archivedAt !== null,
        mergedIntoId: account.mergedIntoId,
        required: account.templateKey !== null && REQUIRED_CATEGORY_KEYS.has(account.templateKey),
        balanceMinor: (DEBIT_NORMAL.has(account.type) ? net : -net).toString(),
        currency: account.currency,
        foreignBalanceMinor: account.currency !== space.functionalCurrency && !account.isGroup ? (DEBIT_NORMAL.has(account.type) ? fx : -fx).toString() : null,
      };
    });
  }

  /**
   * US-009 / FR-013–015, FR-018. Posts one balanced entry. The checks here give typed errors;
   * the database checks the same rules again, so nothing unbalanced can be written by any path.
   */
  async post(actor: User, spaceId: string, idempotencyKey: string, input: EntryInput): Promise<EntryView> {
    const space = await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    const hash = requestHash(input);

    const replay = await this.findByKey(spaceId, idempotencyKey);
    if (replay) return this.replayOrConflict(replay, hash);

    this.assertBalanced(input.lines);
    await this.assertPostable(actor.id, spaceId, input.lines, space.kind);
    await this.assertFx(spaceId, space.functionalCurrency, input);

    try {
      const entryId = await this.db.transaction(async (tx) => {
        const [entry] = await tx
          .insert(journalEntries)
          .values({
            spaceId,
            entryDate: input.date,
            description: input.description,
            currency: space.functionalCurrency,
            source: 'manual',
            idempotencyKey,
            requestHash: hash,
            actorUserId: actor.id,
            transactionCurrency: input.fx?.currency ?? null,
            fxRate: input.fx?.rate ?? null,
            rateSource: input.fx?.rateSource.trim() ?? null,
            createdAt: this.clock.now(),
          })
          .returning({ id: journalEntries.id });
        await tx.insert(journalLines).values(
          input.lines.map((l, i) => ({
            entryId: entry!.id,
            lineNo: i + 1,
            accountId: l.accountId,
            direction: l.direction,
            amountMinor: BigInt(l.amountMinor),
            foreignAmountMinor: l.foreignAmountMinor === undefined ? null : BigInt(l.foreignAmountMinor),
          })),
        );
        // FR-279: its income and expense lines go in the cost centre and project named; the database checks both (0076).
        for (const [kind, valueId] of [
          ['cost_centre', input.dimensions?.costCentreId],
          ['project', input.dimensions?.projectId],
        ] as const) {
          if (!valueId) continue;
          await tx.execute(sql`
            insert into line_dimensions (space_id, line_id, kind, value_id, actor_user_id, assigned_at)
            select ${spaceId}, l.id, ${kind}, ${valueId}, ${actor.id}, ${this.clock.now()}
              from journal_lines l join accounts a on a.id = l.account_id
             where l.entry_id = ${entry!.id} and a.type in ('income', 'expense')
          `);
        }
        return entry!.id;
      });
      return (await this.entriesByIds([entryId]))[0]!;
    } catch (err) {
      // Two requests with one key raced; the loser answers like a replay.
      if (isUniqueViolation(err)) {
        const winner = await this.findByKey(spaceId, idempotencyKey);
        if (winner) return this.replayOrConflict(winner, hash);
      }
      throw dbRefusal(err) ?? err;
    }
  }

  /**
   * US-011 / FR-017. Corrects a posted entry by posting its mirror image with a reason. The
   * original is never touched; together the two net to zero, and both stay in the record.
   */
  async reverse(
    actor: User,
    spaceId: string,
    entryId: string,
    idempotencyKey: string,
    input: ReversalInput,
  ): Promise<EntryView> {
    const space = await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    const [original] = await this.db
      .select()
      .from(journalEntries)
      .where(and(eq(journalEntries.id, entryId), eq(journalEntries.spaceId, spaceId)));
    if (!original) return this.privacy.entryNotFound(actor.id, spaceId, entryId, 'reverse');

    const hash = reversalHash(entryId, input);
    const replay = await this.findByKey(spaceId, idempotencyKey);
    if (replay) return this.replayOrConflict(replay, hash);
    const date = input.date ?? (await this.todayIn(spaceId));

    if (original.reversesEntryId) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'cannot_reverse_reversal', 'A reversal cannot itself be reversed.');
    }
    // US-096 / FR-207: revenue behind an e-CF is never changed silently — a credit note corrects it.
    const ecf = await this.db.execute(sql`
      select d.id from sales s join ecf_documents d on d.sale_id = s.id and d.corrects_id is null
       where s.entry_id = ${entryId}
         and (select t.to_state from ecf_transitions t where t.document_id = d.id order by t.seq desc limit 1) <> 'rejected'
       limit 1
    `);
    if (ecf.rows.length > 0) {
      throw new AppError(HttpStatus.CONFLICT, 'ecf_correction_required', 'This sale has its e-CF: correct it with a credit note, not a reversal.', { documentId: (ecf.rows[0] as { id: string }).id });
    }
    const [existing] = await this.db
      .select({ id: journalEntries.id })
      .from(journalEntries)
      .where(eq(journalEntries.reversesEntryId, entryId));
    if (existing) {
      throw new AppError(HttpStatus.CONFLICT, 'entry_already_reversed', 'This entry has already been reversed.', {
        reversalEntryId: existing.id,
      });
    }
    if (date < original.entryDate) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'reversal_before_original', 'A reversal cannot be dated before its entry.');
    }

    const originalLines = await this.db
      .select()
      .from(journalLines)
      .where(eq(journalLines.entryId, entryId))
      .orderBy(asc(journalLines.lineNo));
    if (space.kind === 'business') {
      const touched = await this.db.select().from(accounts).where(inArray(accounts.id, originalLines.map((l) => l.accountId)));
      const control = touched.find(isControlAccount);
      if (control) throw controlAccountRefusal(control.id);
    }

    try {
      const reversalId = await this.db.transaction(async (tx) => {
        const [entry] = await tx
          .insert(journalEntries)
          .values({
            spaceId,
            entryDate: date,
            description: original.description,
            currency: space.functionalCurrency,
            source: 'correction',
            idempotencyKey,
            requestHash: hash,
            actorUserId: actor.id,
            reversesEntryId: entryId,
            // Undoing a transfer is itself a transfer: it moves the money back.
            isTransfer: original.isTransfer,
            reversalReason: input.reason,
            reversalNote: input.note ?? null,
            // FR-024: undone at the rate it was done at, so both the pesos and the dollars net to zero.
            transactionCurrency: original.transactionCurrency,
            fxRate: original.fxRate,
            rateSource: original.rateSource,
            createdAt: this.clock.now(),
          })
          .returning({ id: journalEntries.id });
        await tx.insert(journalLines).values(
          originalLines.map((l) => ({
            entryId: entry!.id,
            lineNo: l.lineNo,
            accountId: l.accountId,
            direction: l.direction === 'debit' ? ('credit' as const) : ('debit' as const),
            amountMinor: l.amountMinor,
            foreignAmountMinor: l.foreignAmountMinor,
          })),
        );
        // US-121: a reversal sits where its entry sat, so a cost centre's figures net to zero after a correction.
        await tx.execute(sql`
          insert into line_dimensions (space_id, line_id, kind, value_id, actor_user_id, assigned_at)
          select ${spaceId}, r.id, d.kind, d.value_id, ${actor.id}, ${this.clock.now()}
            from journal_lines o
            join line_dimensions d on d.line_id = o.id
            join journal_lines r on r.entry_id = ${entry!.id} and r.line_no = o.line_no
           where o.entry_id = ${entryId}
        `);
        return entry!.id;
      });
      return (await this.entriesByIds([reversalId]))[0]!;
    } catch (err) {
      if (isOneReversalViolation(err)) {
        throw new AppError(HttpStatus.CONFLICT, 'entry_already_reversed', 'This entry has already been reversed.');
      }
      if (isUniqueViolation(err)) {
        const winner = await this.findByKey(spaceId, idempotencyKey);
        if (winner) return this.replayOrConflict(winner, hash);
      }
      throw dbRefusal(err) ?? err;
    }
  }

  /**
   * US-014 / FR-027, FR-028. Moves money between two of the space's own money accounts as one
   * action. It is stored as two lines and never counts as income or spending (INV-06); the database
   * refuses a transfer touching anything but money accounts.
   */
  async transfer(actor: User, spaceId: string, idempotencyKey: string, input: TransferInput): Promise<EntryView> {
    const space = await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    const hash = transferHash(input);
    const replay = await this.findByKey(spaceId, idempotencyKey);
    if (replay) return this.replayOrConflict(replay, hash);

    if (input.fromAccountId === input.toAccountId) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'transfer_same_account', 'Money has to move between two different accounts.');
    }
    const lines: LineInput[] = [
      { accountId: input.toAccountId, direction: 'debit', amountMinor: input.amountMinor },
      { accountId: input.fromAccountId, direction: 'credit', amountMinor: input.amountMinor },
    ];
    await this.assertPostable(actor.id, spaceId, lines);
    const found = await this.db
      .select({ id: accounts.id, moneyKind: accounts.moneyKind })
      .from(accounts)
      .where(inArray(accounts.id, [input.fromAccountId, input.toAccountId]));
    for (const a of found) {
      if (!a.moneyKind) {
        throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_money', 'A transfer only moves between money accounts.', {
          accountId: a.id,
        });
      }
    }

    try {
      const entryId = await this.db.transaction(async (tx) => {
        const [entry] = await tx
          .insert(journalEntries)
          .values({
            spaceId,
            entryDate: input.date,
            description: input.description ?? 'Transferencia',
            currency: space.functionalCurrency,
            source: 'manual',
            idempotencyKey,
            requestHash: hash,
            actorUserId: actor.id,
            isTransfer: true,
            createdAt: this.clock.now(),
          })
          .returning({ id: journalEntries.id });
        await tx.insert(journalLines).values(
          lines.map((l, i) => ({
            entryId: entry!.id,
            lineNo: i + 1,
            accountId: l.accountId,
            direction: l.direction,
            amountMinor: BigInt(l.amountMinor),
          })),
        );
        return entry!.id;
      });
      return (await this.entriesByIds([entryId]))[0]!;
    } catch (err) {
      if (isUniqueViolation(err)) {
        const winner = await this.findByKey(spaceId, idempotencyKey);
        if (winner) return this.replayOrConflict(winner, hash);
      }
      throw dbRefusal(err) ?? err;
    }
  }

  async getEntry(userId: string, spaceId: string, entryId: string): Promise<EntryView> {
    await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const [row] = await this.db
      .select({ id: journalEntries.id })
      .from(journalEntries)
      .where(and(eq(journalEntries.id, entryId), eq(journalEntries.spaceId, spaceId)));
    if (!row) await this.privacy.entryNotFound(userId, spaceId, entryId, 'read');
    return (await this.entriesByIds([row!.id]))[0]!;
  }

  async listEntries(userId: string, spaceId: string, limit: number): Promise<EntryView[]> {
    await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const recent = await this.db
      .select({ id: journalEntries.id })
      .from(journalEntries)
      .where(eq(journalEntries.spaceId, spaceId))
      .orderBy(desc(journalEntries.entryDate), desc(journalEntries.createdAt))
      .limit(limit);
    return this.entriesByIds(recent.map((r) => r.id));
  }

  /** Today's date in the space's own time zone, as YYYY-MM-DD. */
  private async todayIn(spaceId: string): Promise<string> {
    const [space] = await this.db.select({ timezone: spaces.timezone }).from(spaces).where(eq(spaces.id, spaceId));
    return new Intl.DateTimeFormat('en-CA', { timeZone: space?.timezone ?? 'America/Santo_Domingo' }).format(
      this.clock.now(),
    );
  }

  private assertBalanced(lines: LineInput[]): void {
    let debits = 0n;
    let credits = 0n;
    for (const l of lines) {
      if (l.direction === 'debit') debits += BigInt(l.amountMinor);
      else credits += BigInt(l.amountMinor);
    }
    if (debits !== credits) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'entry_unbalanced', 'Debits must equal credits.', {
        debitsMinor: debits.toString(),
        creditsMinor: credits.toString(),
      });
    }
  }

  private async assertPostable(userId: string, spaceId: string, lines: LineInput[], kind?: SpaceKind): Promise<void> {
    const ids = [...new Set(lines.map((l) => l.accountId))];
    const found = await this.db
      .select()
      .from(accounts)
      .where(and(eq(accounts.spaceId, spaceId), inArray(accounts.id, ids)));
    const byId = new Map<string, Account>(found.map((a) => [a.id, a]));
    for (const id of ids) {
      const account = byId.get(id);
      // An account of another space, or private to another member, looks exactly like one that does
      // not exist (the second is recorded, AC-07.8).
      if (!account) return this.privacy.accountNotFound(userId, spaceId, id, 'post', HttpStatus.BAD_REQUEST);
      if (account.isGroup || account.archivedAt) {
        throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_postable', 'This account cannot receive entries.', {
          accountId: id,
        });
      }
      if (kind === 'business' && isControlAccount(account)) throw controlAccountRefusal(id);
    }
  }

  private async findByKey(spaceId: string, key: string): Promise<JournalEntry | undefined> {
    const [row] = await this.db
      .select()
      .from(journalEntries)
      .where(and(eq(journalEntries.spaceId, spaceId), eq(journalEntries.idempotencyKey, key)));
    return row;
  }

  /** FR-018: the same key and body return the original entry; a different body is refused. */
  private async replayOrConflict(existing: JournalEntry, hash: string): Promise<EntryView> {
    if (existing.requestHash !== hash) {
      throw new AppError(
        HttpStatus.CONFLICT,
        'idempotency_key_reused',
        'This idempotency key was already used for a different entry.',
      );
    }
    return (await this.entriesByIds([existing.id]))[0]!;
  }

  /**
   * FR-024: a line on an account held in another currency carries its foreign amount, the entry names that
   * currency, its rate and the rate's source, and the line's pesos are exactly the foreign amount at that
   * rate. Lines in the functional currency carry no foreign amount. The database checks the same (0075).
   */
  private async assertFx(spaceId: string, functional: string, input: EntryInput): Promise<void> {
    const ids = [...new Set(input.lines.map((l) => l.accountId))];
    const found = await this.db.select({ id: accounts.id, currency: accounts.currency }).from(accounts).where(and(eq(accounts.spaceId, spaceId), inArray(accounts.id, ids)));
    const currencyOf = new Map(found.map((a) => [a.id, a.currency]));
    const foreign = [...new Set(found.filter((a) => a.currency !== functional).map((a) => a.currency))];
    if (foreign.length > 1) throw new AppError(HttpStatus.BAD_REQUEST, 'fx_one_currency', 'An entry moves one foreign currency at a time.', { currencies: foreign });
    if (foreign.length === 0) {
      if (input.fx || input.lines.some((l) => l.foreignAmountMinor !== undefined)) {
        throw new AppError(HttpStatus.BAD_REQUEST, 'fx_not_needed', 'No account in this entry is held in another currency.');
      }
      return;
    }
    const currency = foreign[0]!;
    if (!input.fx || input.fx.currency !== currency || parseRate(input.fx.rate) === null || !input.fx.rateSource.trim()) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'fx_rate_required', 'Say the rate this entry was converted at, and where it came from.', { currency });
    }
    for (const l of input.lines) {
      const isForeign = currencyOf.get(l.accountId) !== functional;
      if (!isForeign) {
        if (l.foreignAmountMinor !== undefined) throw new AppError(HttpStatus.BAD_REQUEST, 'fx_not_needed', 'Only a line of the foreign account carries a foreign amount.', { accountId: l.accountId });
        continue;
      }
      if (l.foreignAmountMinor === undefined) throw new AppError(HttpStatus.BAD_REQUEST, 'foreign_amount_required', 'Give the amount in the account’s own currency.', { accountId: l.accountId, currency });
      const expected = convertMinor(BigInt(l.foreignAmountMinor), input.fx.rate);
      if (expected !== BigInt(l.amountMinor)) {
        throw new AppError(HttpStatus.BAD_REQUEST, 'fx_amount_mismatch', 'The amount in pesos is not the foreign amount at the rate given.', {
          accountId: l.accountId,
          expectedMinor: expected.toString(),
        });
      }
    }
  }

  private async entriesByIds(ids: string[]): Promise<EntryView[]> {
    if (ids.length === 0) return [];
    const [entries, lines, reversals] = await Promise.all([
      this.db.select().from(journalEntries).where(inArray(journalEntries.id, ids)),
      this.db.select().from(journalLines).where(inArray(journalLines.entryId, ids)).orderBy(asc(journalLines.lineNo)),
      this.db
        .select({ id: journalEntries.id, reverses: journalEntries.reversesEntryId })
        .from(journalEntries)
        .where(inArray(journalEntries.reversesEntryId, ids)),
    ]);
    const tags = lines.length
      ? await this.db
          .select({ lineId: lineDimensions.lineId, kind: lineDimensions.kind, valueId: lineDimensions.valueId })
          .from(lineDimensions)
          .where(
            inArray(
              lineDimensions.lineId,
              lines.map((l) => l.id),
            ),
          )
      : [];
    const tagOf = (entryId: string, kind: 'cost_centre' | 'project') => {
      const ids = new Set(lines.filter((l) => l.entryId === entryId).map((l) => l.id));
      return tags.find((x) => x.kind === kind && ids.has(x.lineId))?.valueId ?? null;
    };
    const byId = new Map(entries.map((e) => [e.id, e]));
    const reversedBy = new Map(reversals.map((r) => [r.reverses!, r.id]));
    return ids.flatMap((id) => {
      const e = byId.get(id);
      if (!e) return [];
      return [
        {
          id: e.id,
          date: e.entryDate,
          description: e.description,
          currency: e.currency,
          source: e.source,
          actorUserId: e.actorUserId,
          createdAt: e.createdAt.toISOString(),
          reversesEntryId: e.reversesEntryId,
          reversalReason: e.reversalReason,
          reversalNote: e.reversalNote,
          reversedByEntryId: reversedBy.get(e.id) ?? null,
          isTransfer: e.isTransfer,
          dimensions: { costCentreId: tagOf(e.id, 'cost_centre'), projectId: tagOf(e.id, 'project') },
          fx: e.transactionCurrency ? { currency: e.transactionCurrency, rate: e.fxRate!, rateSource: e.rateSource! } : null,
          lines: lines
            .filter((l) => l.entryId === id)
            .map((l) => ({
              lineNo: l.lineNo,
              accountId: l.accountId,
              direction: l.direction,
              amountMinor: l.amountMinor.toString(),
              ...(l.foreignAmountMinor !== null ? { foreignAmountMinor: l.foreignAmountMinor.toString() } : {}),
            })),
        },
      ];
    });
  }
}
