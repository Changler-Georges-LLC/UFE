import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gte, inArray, isNull, lte, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { Privacy } from '../db/privacy';
import {
  Account,
  accounts,
  connectionFacts,
  journalEntries,
  journalLines,
  Reconciliation,
  reconciliations,
  ReconciliationState,
  StatementImport,
  statementImports,
  StatementLine,
  StatementLineState,
  statementLines,
  statementMatchRejections,
  spaces,
  User,
  VarianceReason,
} from '../db/schema';
import { controlAccountRefusal, dbRefusal, isControlAccount, isUniqueViolation } from '../ledger/ledger.service';
import { SpacesService } from '../spaces/spaces.service';
import { parseStatement, rowKeys, StatementFormatError } from './statement-parser';

/** A statement can hold this many rows; a longer one is split by month. */
export const MAX_STATEMENT_ROWS = 2000;
/** How far apart the bank's date and the entry's date may be for a match to be proposed. */
const MATCH_WINDOW_DAYS = 5;

export interface ImportInput {
  accountId: string;
  csv: string;
  fileName?: string;
}

export interface ImportView {
  id: string;
  accountId: string;
  fileName: string | null;
  createdAt: string;
  readableCount: number;
  newCount: number;
  /** FR-101: rows this account already had — a re-import reports every row here and creates nothing. */
  alreadyRecordedCount: number;
  /** FR-104: each row that could not be read, named by its line. */
  unreadable: { line: number; reason: string; raw: string }[];
  periodStart: string | null;
  periodEnd: string | null;
  closingBalanceMinor: string | null;
}

export interface ImportResult {
  import: ImportView;
  rows: { line: number; state: 'new' | 'already_recorded'; lineId: string }[];
}

export interface StatementLineView {
  id: string;
  accountId: string;
  postedOn: string;
  description: string;
  reference: string | null;
  amountMinor: string;
  state: StatementLineState;
  entryId: string | null;
  /** FR-100: an entry already in the books that looks like this movement — proposed, never posted. */
  proposal: { entryId: string; entryDate: string; description: string } | null;
  /** E24 / US-111, FR-247: days since the bank dated it, while it waits — it never drops off the queue. */
  ageDays: number | null;
  /** E24 / US-109: brought by a bank connection — which provider transaction, and which part of it (FR-250). */
  provider: { factId: string; provider: string; providerRef: string; part: 'movement' | 'fee' } | null;
}

/** E24 / US-111: the connected bank's view of an account, beside its movements. */
export interface BankFeedView {
  holds: { factId: string; provider: string; date: string; amountMinor: string; description: string; ageDays: number }[];
  queue: { count: number; oldestDays: number | null };
  sources: { connectionId: string; accountRef: string; provider: string; lastReadAt: string | null; unavailable: { since: string; reason: string } | null }[];
}

export interface ManualLineInput {
  accountId: string;
  postedOn: string;
  description: string;
  amountMinor: string;
  reference?: string;
}

export type ConfirmInput = { entryId: string } | { counterAccountId: string; description?: string };

export interface ReconcileInput {
  accountId: string;
  periodStart: string;
  periodEnd: string;
  statementClosingMinor: string;
  varianceReason?: VarianceReason;
  note?: string;
}

export interface ReconciliationView {
  id: string;
  accountId: string;
  periodStart: string;
  periodEnd: string;
  statementClosingMinor: string;
  computedMinor: string;
  varianceMinor: string;
  state: ReconciliationState;
  varianceReason: VarianceReason | null;
  note: string | null;
  checkedAt: string;
  /** Bank movements in the period still waiting for a match: usually where a variance lives. */
  unmatchedInPeriod: number;
}

const importView = (i: StatementImport): ImportView => ({
  id: i.id,
  accountId: i.accountId,
  fileName: i.fileName,
  createdAt: i.createdAt.toISOString(),
  readableCount: i.readableCount,
  newCount: i.newCount,
  alreadyRecordedCount: i.alreadyRecordedCount,
  unreadable: i.unreadable,
  periodStart: i.periodStart,
  periodEnd: i.periodEnd,
  closingBalanceMinor: i.closingBalanceMinor?.toString() ?? null,
});

const addDays = (iso: string, days: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const dayGap = (a: string, b: string) => Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000;

/**
 * US-050 / FR-100–FR-102, FR-104: a bank statement imported, matched and reconciled. An import posts
 * nothing; every entry comes from the owner confirming a line. A reconciliation's variance is surfaced
 * and stays unresolved until the books agree or it is carried with a reason.
 */
@Injectable()
export class ReconciliationService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly privacy: Privacy,
  ) {}

  async import(actor: User, spaceId: string, input: ImportInput): Promise<ImportResult> {
    await this.business(actor.id, spaceId, 'ledger.post');
    const account = await this.statementAccount(actor.id, spaceId, input.accountId);
    let parsed;
    try {
      parsed = parseStatement(input.csv);
    } catch (err) {
      if (err instanceof StatementFormatError) {
        const message = err.code === 'statement_empty' ? 'The file is empty.' : 'The header needs a date, a description and an amount (or debit and credit) column.';
        throw new AppError(HttpStatus.BAD_REQUEST, err.code, message);
      }
      throw err;
    }
    if (parsed.rows.length + parsed.unreadable.length > MAX_STATEMENT_ROWS) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'statement_too_long', `A statement holds at most ${MAX_STATEMENT_ROWS} rows; import it a month at a time.`);
    }
    const keys = rowKeys(account.id, parsed.rows);
    const dates = parsed.rows.map((r) => r.postedOn).sort();
    const lastWithBalance = [...parsed.rows].reverse().find((r) => r.balanceMinor !== null);

    return this.db.transaction(async (tx) => {
      const now = this.clock.now();
      const [imp] = await tx
        .insert(statementImports)
        .values({
          spaceId,
          accountId: account.id,
          fileName: input.fileName ?? null,
          fileHash: createHash('sha256').update(input.csv).digest('hex'),
          readableCount: parsed.rows.length,
          newCount: 0,
          alreadyRecordedCount: 0,
          unreadable: parsed.unreadable,
          periodStart: dates[0] ?? null,
          periodEnd: dates.at(-1) ?? null,
          closingBalanceMinor: lastWithBalance?.balanceMinor ?? null,
          actorUserId: actor.id,
          createdAt: now,
        })
        .returning();
      // FR-101: a row the account already has is left as it is — matched, recorded or waiting.
      const inserted =
        parsed.rows.length === 0
          ? []
          : await tx
              .insert(statementLines)
              .values(
                parsed.rows.map((r, i) => ({
                  spaceId,
                  accountId: account.id,
                  importId: imp!.id,
                  rowKey: keys[i]!,
                  lineNo: r.line,
                  postedOn: r.postedOn,
                  description: r.description,
                  reference: r.reference,
                  amountMinor: r.amountMinor,
                  actorUserId: actor.id,
                  createdAt: now,
                })),
              )
              .onConflictDoNothing({ target: [statementLines.accountId, statementLines.rowKey] })
              .returning({ id: statementLines.id, rowKey: statementLines.rowKey });
      const fresh = new Set(inserted.map((r) => r.rowKey));
      const all = keys.length === 0 ? [] : await tx.select({ id: statementLines.id, rowKey: statementLines.rowKey }).from(statementLines).where(and(eq(statementLines.accountId, account.id), inArray(statementLines.rowKey, keys)));
      const idOf = new Map(all.map((r) => [r.rowKey, r.id]));
      const [saved] = await tx
        .update(statementImports)
        .set({ newCount: fresh.size, alreadyRecordedCount: parsed.rows.length - fresh.size })
        .where(eq(statementImports.id, imp!.id))
        .returning();
      return {
        import: importView(saved!),
        rows: parsed.rows.map((r, i) => ({ line: r.line, state: fresh.has(keys[i]!) ? ('new' as const) : ('already_recorded' as const), lineId: idOf.get(keys[i]!)! })),
      };
    });
  }

  async imports(userId: string, spaceId: string, accountId: string): Promise<ImportView[]> {
    await this.business(userId, spaceId, 'ledger.read');
    const rows = await this.db
      .select()
      .from(statementImports)
      .where(and(eq(statementImports.spaceId, spaceId), eq(statementImports.accountId, accountId)))
      .orderBy(desc(statementImports.createdAt))
      .limit(10);
    return rows.map(importView);
  }

  async lines(userId: string, spaceId: string, accountId: string, state?: StatementLineState): Promise<StatementLineView[]> {
    const space = await this.business(userId, spaceId, 'ledger.read');
    const today = this.today(space.timezone);
    const rows = await this.db
      .select()
      .from(statementLines)
      .where(and(eq(statementLines.spaceId, spaceId), eq(statementLines.accountId, accountId), ...(state ? [eq(statementLines.state, state)] : [])))
      .orderBy(asc(statementLines.postedOn), asc(statementLines.lineNo), asc(statementLines.createdAt))
      .limit(500);
    const proposals = await this.propose(accountId, rows.filter((r) => r.state === 'unmatched'));
    const sources = await this.sources(rows);
    return rows.map((r) => ({
      id: r.id,
      accountId: r.accountId,
      postedOn: r.postedOn,
      description: r.description,
      reference: r.reference,
      amountMinor: r.amountMinor.toString(),
      state: r.state,
      entryId: r.entryId,
      proposal: proposals.get(r.id) ?? null,
      ageDays: r.state === 'unmatched' ? dayGap(r.postedOn, today) : null,
      provider: sources.get(r.id) ?? null,
    }));
  }

  /**
   * E24 / US-111: what the connected bank says about this account beyond its movements — authorisations still
   * pending (FR-246: holds, never entries), how long the oldest movement has waited (FR-247), and, per linked
   * bank account, when it was last read or since when the bank could not read it (FR-252).
   */
  async feed(userId: string, spaceId: string, accountId: string): Promise<BankFeedView> {
    const space = await this.business(userId, spaceId, 'ledger.read');
    const today = this.today(space.timezone);
    const holds = await this.db.execute(sql`
      select f.id, f.provider, f.payload->>'date' as date, f.payload->>'amountMinor' as amount, f.payload->>'description' as description
        from provider_account_links k
        join connection_facts f on f.connection_id = k.connection_id and f.account_ref = k.account_ref
       where k.account_id = ${accountId} and k.space_id = ${spaceId} and f.scope = 'transactions' and f.payload->>'status' = 'pending'
         and not exists (select 1 from connection_facts p where p.connection_id = f.connection_id and p.payload->>'pendingRef' = f.provider_ref)
       order by f.payload->>'date', f.provider_ref
    `);
    const reads = await this.db.execute(sql`
      select k.connection_id, k.account_ref, c.provider,
             (select max(r.at) from connection_account_reads r where r.connection_id = k.connection_id and r.account_ref = k.account_ref and r.outcome = 'read') as last_read,
             (select r.reason from connection_account_reads r where r.connection_id = k.connection_id and r.account_ref = k.account_ref order by r.at desc limit 1) as last_reason,
             (select min(r.at) from connection_account_reads r where r.connection_id = k.connection_id and r.account_ref = k.account_ref and r.outcome = 'unavailable'
                and r.at > coalesce((select max(x.at) from connection_account_reads x where x.connection_id = k.connection_id and x.account_ref = k.account_ref and x.outcome = 'read'), '-infinity')) as down_since
        from provider_account_links k join connections c on c.id = k.connection_id
       where k.account_id = ${accountId} and k.space_id = ${spaceId}
    `);
    const waiting = await this.db
      .select({ n: sql<number>`count(*)::int`, oldest: sql<string | null>`min(${statementLines.postedOn})::text` })
      .from(statementLines)
      .where(and(eq(statementLines.accountId, accountId), eq(statementLines.spaceId, spaceId), eq(statementLines.state, 'unmatched')));
    const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
    return {
      holds: (holds.rows as { id: string; provider: string; date: string; amount: string; description: string }[]).map((h) => ({ factId: h.id, provider: h.provider, date: h.date, amountMinor: h.amount, description: h.description, ageDays: dayGap(h.date, today) })),
      queue: { count: waiting[0]?.n ?? 0, oldestDays: waiting[0]?.oldest ? dayGap(waiting[0].oldest, today) : null },
      sources: (reads.rows as { connection_id: string; account_ref: string; provider: string; last_read: unknown; last_reason: string | null; down_since: unknown }[]).map((r) => ({
        connectionId: r.connection_id,
        accountRef: r.account_ref,
        provider: r.provider,
        lastReadAt: iso(r.last_read),
        unavailable: r.down_since ? { since: iso(r.down_since)!, reason: r.last_reason ?? 'unknown' } : null,
      })),
    };
  }

  /** E24: the provider transaction behind each line that a bank connection brought. */
  private async sources(rows: StatementLine[]): Promise<Map<string, NonNullable<StatementLineView['provider']>>> {
    const fed = rows.filter((r) => r.factId !== null);
    const out = new Map<string, NonNullable<StatementLineView['provider']>>();
    if (fed.length === 0) return out;
    const facts = await this.db
      .select({ id: connectionFacts.id, provider: connectionFacts.provider, ref: connectionFacts.providerRef })
      .from(connectionFacts)
      .where(inArray(connectionFacts.id, fed.map((r) => r.factId!)));
    for (const r of fed) {
      const f = facts.find((x) => x.id === r.factId)!;
      out.set(r.id, { factId: f.id, provider: f.provider, providerRef: f.ref, part: r.providerPart! });
    }
    return out;
  }

  /** FR-104: an unreadable row, entered by hand; it then waits for confirmation like any other. */
  async manual(actor: User, spaceId: string, input: ManualLineInput): Promise<StatementLineView> {
    const space = await this.business(actor.id, spaceId, 'ledger.post');
    const account = await this.statementAccount(actor.id, spaceId, input.accountId);
    if (input.postedOn > this.today(space.timezone)) throw new AppError(HttpStatus.BAD_REQUEST, 'date_in_future', 'A bank movement is dated today or before.');
    const row = { postedOn: input.postedOn, description: input.description, reference: input.reference ?? null, amountMinor: BigInt(input.amountMinor) };
    // The same key an import would give it, so importing the corrected file later finds it already here.
    const [key] = rowKeys(account.id, [row]);
    await this.db
      .insert(statementLines)
      .values({ spaceId, accountId: account.id, rowKey: key!, ...row, actorUserId: actor.id, createdAt: this.clock.now() })
      .onConflictDoNothing({ target: [statementLines.accountId, statementLines.rowKey] });
    const [line] = await this.db.select().from(statementLines).where(and(eq(statementLines.accountId, account.id), eq(statementLines.rowKey, key!)));
    return this.lineView(line!);
  }

  /**
   * FR-100: nothing posts without the owner. A line is matched to an entry already in the books, or
   * recorded as a new entry against the category (or account) the owner names.
   */
  async confirm(actor: User, spaceId: string, lineId: string, input: ConfirmInput): Promise<StatementLineView> {
    const space = await this.business(actor.id, spaceId, 'ledger.post');
    const line = await this.findLine(spaceId, lineId);
    if (line.state !== 'unmatched') throw new AppError(HttpStatus.CONFLICT, 'statement_line_confirmed', 'This bank movement is already confirmed.');

    if ('entryId' in input) {
      const [entry] = await this.db.select().from(journalEntries).where(and(eq(journalEntries.id, input.entryId), eq(journalEntries.spaceId, spaceId)));
      if (!entry) throw new AppError(HttpStatus.NOT_FOUND, 'entry_not_found', 'No entry with this id in the space.');
      const net = await this.netOnAccount(input.entryId, line.accountId);
      if (net !== line.amountMinor) {
        throw new AppError(HttpStatus.CONFLICT, 'match_amount_differs', 'The entry does not move this account by the same amount.', {
          entryMinor: net.toString(),
          lineMinor: line.amountMinor.toString(),
        });
      }
      return this.settle(line, { state: 'matched', entryId: entry.id }, actor);
    }

    const chart = await this.db.select().from(accounts).where(eq(accounts.spaceId, spaceId));
    const counter = chart.find((a) => a.id === input.counterAccountId);
    if (!counter) return this.privacy.accountNotFound(actor.id, spaceId, input.counterAccountId, 'post', HttpStatus.BAD_REQUEST);
    if (counter.isGroup || counter.archivedAt) throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_postable', 'This account cannot receive entries.');
    if (counter.id === line.accountId) throw new AppError(HttpStatus.BAD_REQUEST, 'transfer_same_account', 'The other side must be another account.');
    if (isControlAccount(counter)) throw controlAccountRefusal(counter.id);
    const amount = line.amountMinor < 0n ? -line.amountMinor : line.amountMinor;
    const into = line.amountMinor > 0n;

    try {
      // The view is built once the transaction is done: it reads with its own queries.
      const saved = await this.db.transaction(async (tx) => {
        const [locked] = await tx.select().from(statementLines).where(eq(statementLines.id, line.id)).for('update');
        if (locked!.state !== 'unmatched') throw new AppError(HttpStatus.CONFLICT, 'statement_line_confirmed', 'This bank movement is already confirmed.');
        const [entry] = await tx
          .insert(journalEntries)
          .values({
            spaceId,
            entryDate: line.postedOn,
            description: input.description?.trim() || line.description,
            currency: space.functionalCurrency,
            source: 'import',
            idempotencyKey: `statement-line:${line.id}`,
            requestHash: line.rowKey,
            actorUserId: actor.id,
            // Between two money accounts it is a transfer, and moves no income or spending.
            isTransfer: counter.moneyKind !== null,
            createdAt: this.clock.now(),
          })
          .returning({ id: journalEntries.id });
        await tx.insert(journalLines).values([
          { entryId: entry!.id, lineNo: 1, accountId: into ? line.accountId : counter.id, direction: 'debit', amountMinor: amount },
          { entryId: entry!.id, lineNo: 2, accountId: into ? counter.id : line.accountId, direction: 'credit', amountMinor: amount },
        ]);
        const [saved] = await tx
          .update(statementLines)
          .set({ state: 'recorded', entryId: entry!.id, confirmedByUserId: actor.id, confirmedAt: this.clock.now() })
          .where(eq(statementLines.id, line.id))
          .returning();
        return saved!;
      });
      return await this.lineView(saved);
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw dbRefusal(err) ?? err;
    }
  }

  /** A wrong match is undone as a link: the entry stays, the bank movement waits again. */
  async unmatch(actor: User, spaceId: string, lineId: string): Promise<StatementLineView> {
    await this.business(actor.id, spaceId, 'ledger.post');
    const line = await this.findLine(spaceId, lineId);
    if (line.state !== 'matched') {
      throw new AppError(HttpStatus.CONFLICT, 'statement_line_not_matched', 'Only a match can be undone; a recorded entry is reversed instead.');
    }
    // FR-251, FR-248: undone as a link — and remembered, so it is not proposed again for this counterparty.
    const saved = await this.db.transaction(async (tx) => {
      await tx
        .insert(statementMatchRejections)
        .values({ spaceId, accountId: line.accountId, counterparty: counterpartyOf(line.description), entryId: line.entryId!, lineId: line.id, kind: 'undone', actorUserId: actor.id, createdAt: this.clock.now() })
        .onConflictDoNothing();
      const [row] = await tx
        .update(statementLines)
        .set({ state: 'unmatched', entryId: null, confirmedByUserId: null, confirmedAt: null })
        .where(eq(statementLines.id, line.id))
        .returning();
      return row!;
    });
    return this.lineView(saved);
  }

  /**
   * US-110 / FR-248, AC-24.4: "that is not it". The proposal is set aside for this movement and for every
   * later one from the same counterparty on this account; the next likely entry, if any, is proposed instead.
   */
  async reject(actor: User, spaceId: string, lineId: string, entryId: string): Promise<StatementLineView> {
    await this.business(actor.id, spaceId, 'ledger.post');
    const line = await this.findLine(spaceId, lineId);
    if (line.state !== 'unmatched') throw new AppError(HttpStatus.CONFLICT, 'statement_line_confirmed', 'This bank movement is already confirmed.');
    const [entry] = await this.db.select({ id: journalEntries.id }).from(journalEntries).where(and(eq(journalEntries.id, entryId), eq(journalEntries.spaceId, spaceId)));
    if (!entry) throw new AppError(HttpStatus.NOT_FOUND, 'entry_not_found', 'No entry with this id in the space.');
    await this.db
      .insert(statementMatchRejections)
      .values({ spaceId, accountId: line.accountId, counterparty: counterpartyOf(line.description), entryId: entry.id, lineId: line.id, kind: 'rejected', actorUserId: actor.id, createdAt: this.clock.now() })
      .onConflictDoNothing();
    return this.lineView(line);
  }

  async reconciliationsFor(userId: string, spaceId: string, accountId: string): Promise<ReconciliationView[]> {
    await this.business(userId, spaceId, 'ledger.read');
    const rows = await this.db
      .select()
      .from(reconciliations)
      .where(and(eq(reconciliations.spaceId, spaceId), eq(reconciliations.accountId, accountId)))
      .orderBy(desc(reconciliations.periodEnd))
      .limit(24);
    return Promise.all(rows.map((r) => this.reconciliationView(r)));
  }

  /** FR-102: the statement's closing balance against the books' at the period end; any variance is kept. */
  async reconcile(actor: User, spaceId: string, idempotencyKey: string, input: ReconcileInput): Promise<ReconciliationView> {
    const space = await this.business(actor.id, spaceId, 'ledger.post');
    const [replay] = await this.db.select().from(reconciliations).where(and(eq(reconciliations.spaceId, spaceId), eq(reconciliations.idempotencyKey, idempotencyKey)));
    if (replay) return this.reconciliationView(replay);
    const account = await this.statementAccount(actor.id, spaceId, input.accountId);
    if (input.periodStart > input.periodEnd) throw new AppError(HttpStatus.BAD_REQUEST, 'period_invalid', 'A period starts before it ends.');
    if (input.periodEnd > this.today(space.timezone)) throw new AppError(HttpStatus.BAD_REQUEST, 'date_in_future', 'A statement period ends today or before.');
    this.assertReason(input.varianceReason, input.note);
    const statement = BigInt(input.statementClosingMinor);
    const computed = await this.balanceAt(account.id, input.periodEnd);
    const variance = statement - computed;
    try {
      const [row] = await this.db
        .insert(reconciliations)
        .values({
          spaceId,
          accountId: account.id,
          periodStart: input.periodStart,
          periodEnd: input.periodEnd,
          statementClosingMinor: statement,
          computedMinor: computed,
          varianceMinor: variance,
          ...this.stateFor(variance, input.varianceReason, input.note),
          checkedAt: this.clock.now(),
          actorUserId: actor.id,
          idempotencyKey,
          createdAt: this.clock.now(),
        })
        .returning();
      return this.reconciliationView(row!);
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      const [winner] = await this.db.select().from(reconciliations).where(and(eq(reconciliations.spaceId, spaceId), eq(reconciliations.idempotencyKey, idempotencyKey)));
      if (winner) return this.reconciliationView(winner);
      throw new AppError(HttpStatus.CONFLICT, 'reconciliation_exists', 'This account already has a reconciliation ending on that date; check it again instead.');
    }
  }

  /** After matching or recording what was missing, the books are compared again. A reason no longer needed is dropped. */
  async recheck(actor: User, spaceId: string, id: string): Promise<ReconciliationView> {
    await this.business(actor.id, spaceId, 'ledger.post');
    const rec = await this.findReconciliation(spaceId, id);
    const computed = await this.balanceAt(rec.accountId, rec.periodEnd);
    const variance = rec.statementClosingMinor - computed;
    const keep = variance !== 0n && rec.varianceReason ? { reason: rec.varianceReason, note: rec.note } : { reason: undefined, note: rec.note };
    const [row] = await this.db
      .update(reconciliations)
      .set({ computedMinor: computed, varianceMinor: variance, ...this.stateFor(variance, keep.reason, keep.note ?? undefined), checkedAt: this.clock.now() })
      .where(eq(reconciliations.id, rec.id))
      .returning();
    return this.reconciliationView(row!);
  }

  /** FR-102: a variance the books cannot yet explain is carried forward — with a reason, in plain sight. */
  async carry(actor: User, spaceId: string, id: string, input: { reason: VarianceReason; note?: string }): Promise<ReconciliationView> {
    await this.business(actor.id, spaceId, 'ledger.post');
    const rec = await this.findReconciliation(spaceId, id);
    if (rec.varianceMinor === 0n) throw new AppError(HttpStatus.CONFLICT, 'reconciliation_balanced', 'There is no variance to carry.');
    this.assertReason(input.reason, input.note);
    const [row] = await this.db
      .update(reconciliations)
      .set({ state: 'carried', varianceReason: input.reason, note: input.note?.trim() || null, checkedAt: this.clock.now() })
      .where(eq(reconciliations.id, rec.id))
      .returning();
    return this.reconciliationView(row!);
  }

  /** E10 / FR-103: what still blocks a business close — reconciliations whose variance is unresolved. */
  async unresolved(spaceId: string): Promise<Reconciliation[]> {
    return this.db.select().from(reconciliations).where(and(eq(reconciliations.spaceId, spaceId), eq(reconciliations.state, 'unresolved')));
  }

  private stateFor(variance: bigint, reason: VarianceReason | undefined, note: string | undefined) {
    if (variance === 0n) return { state: 'balanced' as const, varianceReason: null, note: note?.trim() || null };
    if (reason) return { state: 'carried' as const, varianceReason: reason, note: note?.trim() || null };
    return { state: 'unresolved' as const, varianceReason: null, note: note?.trim() || null };
  }

  private assertReason(reason: VarianceReason | undefined, note: string | undefined) {
    if (reason === 'other' && !note?.trim()) throw new AppError(HttpStatus.BAD_REQUEST, 'note_required', 'Say why, when the reason is "other".');
  }

  /** Greedy, in date order: each unmatched line gets the nearest unused entry moving the account by the same amount. */
  private async propose(accountId: string, lines: StatementLine[]): Promise<Map<string, { entryId: string; entryDate: string; description: string }>> {
    const result = new Map<string, { entryId: string; entryDate: string; description: string }>();
    if (lines.length === 0) return result;
    const dates = lines.map((l) => l.postedOn).sort();
    const reversed = sql`exists (select 1 from journal_entries r where r.reverses_entry_id = ${journalEntries.id})`;
    const candidates = await this.db
      .select({
        entryId: journalEntries.id,
        entryDate: journalEntries.entryDate,
        description: journalEntries.description,
        net: sql<string>`sum(case when ${journalLines.direction} = 'debit' then ${journalLines.amountMinor} else -${journalLines.amountMinor} end)::text`,
      })
      .from(journalLines)
      .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
      .leftJoin(statementLines, eq(statementLines.entryId, journalEntries.id))
      .where(
        and(
          eq(journalLines.accountId, accountId),
          gte(journalEntries.entryDate, addDays(dates[0]!, -MATCH_WINDOW_DAYS)),
          lte(journalEntries.entryDate, addDays(dates.at(-1)!, MATCH_WINDOW_DAYS)),
          isNull(statementLines.id),
          isNull(journalEntries.reversesEntryId),
          sql`not ${reversed}`,
        ),
      )
      .groupBy(journalEntries.id, journalEntries.entryDate, journalEntries.description);
    // FR-248: an entry the owner said is not a counterparty's is never proposed for it again.
    const rejected = await this.db
      .select({ counterparty: statementMatchRejections.counterparty, entryId: statementMatchRejections.entryId })
      .from(statementMatchRejections)
      .where(eq(statementMatchRejections.accountId, accountId));
    const turnedDown = new Set(rejected.map((r) => `${r.counterparty}|${r.entryId}`));
    const used = new Set<string>();
    for (const line of [...lines].sort((a, b) => a.postedOn.localeCompare(b.postedOn))) {
      const who = counterpartyOf(line.description);
      const best = candidates
        .filter((c) => !used.has(c.entryId) && !turnedDown.has(`${who}|${c.entryId}`) && BigInt(c.net) === line.amountMinor && dayGap(c.entryDate, line.postedOn) <= MATCH_WINDOW_DAYS)
        .sort((a, b) => dayGap(a.entryDate, line.postedOn) - dayGap(b.entryDate, line.postedOn))[0];
      if (best) {
        used.add(best.entryId);
        result.set(line.id, { entryId: best.entryId, entryDate: best.entryDate, description: best.description });
      }
    }
    return result;
  }

  private async settle(line: StatementLine, link: { state: 'matched'; entryId: string }, actor: User): Promise<StatementLineView> {
    try {
      const [saved] = await this.db
        .update(statementLines)
        .set({ ...link, confirmedByUserId: actor.id, confirmedAt: this.clock.now() })
        .where(and(eq(statementLines.id, line.id), eq(statementLines.state, 'unmatched')))
        .returning();
      if (!saved) throw new AppError(HttpStatus.CONFLICT, 'statement_line_confirmed', 'This bank movement is already confirmed.');
      return this.lineView(saved);
    } catch (err) {
      if (isUniqueViolation(err)) throw new AppError(HttpStatus.CONFLICT, 'entry_already_matched', 'That entry is already matched to another bank movement.');
      throw err;
    }
  }

  private async netOnAccount(entryId: string, accountId: string): Promise<bigint> {
    const [row] = await this.db
      .select({ net: sql<string>`coalesce(sum(case when ${journalLines.direction} = 'debit' then ${journalLines.amountMinor} else -${journalLines.amountMinor} end), 0)::text` })
      .from(journalLines)
      .where(and(eq(journalLines.entryId, entryId), eq(journalLines.accountId, accountId)));
    return BigInt(row!.net);
  }

  private async balanceAt(accountId: string, on: string): Promise<bigint> {
    const [row] = await this.db
      .select({ net: sql<string>`coalesce(sum(case when ${journalLines.direction} = 'debit' then ${journalLines.amountMinor} else -${journalLines.amountMinor} end), 0)::text` })
      .from(journalLines)
      .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
      .where(and(eq(journalLines.accountId, accountId), lte(journalEntries.entryDate, on)));
    return BigInt(row!.net);
  }

  private async reconciliationView(r: Reconciliation): Promise<ReconciliationView> {
    const [count] = await this.db
      .select({ n: sql<number>`count(*)::int` })
      .from(statementLines)
      .where(
        and(
          eq(statementLines.accountId, r.accountId),
          eq(statementLines.state, 'unmatched'),
          gte(statementLines.postedOn, r.periodStart),
          lte(statementLines.postedOn, r.periodEnd),
        ),
      );
    return {
      id: r.id,
      accountId: r.accountId,
      periodStart: r.periodStart,
      periodEnd: r.periodEnd,
      statementClosingMinor: r.statementClosingMinor.toString(),
      computedMinor: r.computedMinor.toString(),
      varianceMinor: r.varianceMinor.toString(),
      state: r.state,
      varianceReason: r.varianceReason,
      note: r.note,
      checkedAt: r.checkedAt.toISOString(),
      unmatchedInPeriod: count?.n ?? 0,
    };
  }

  private async lineView(line: StatementLine): Promise<StatementLineView> {
    const proposal = line.state === 'unmatched' ? (await this.propose(line.accountId, [line])).get(line.id) ?? null : null;
    return {
      id: line.id,
      accountId: line.accountId,
      postedOn: line.postedOn,
      description: line.description,
      reference: line.reference,
      amountMinor: line.amountMinor.toString(),
      state: line.state,
      entryId: line.entryId,
      proposal,
      ageDays: line.state === 'unmatched' ? dayGap(line.postedOn, await this.todayOf(line.spaceId)) : null,
      provider: (await this.sources([line])).get(line.id) ?? null,
    };
  }

  /** A statement comes from a bank or is a count of cash; a card statement reads the other way round and waits for FR-029. */
  private async statementAccount(userId: string, spaceId: string, accountId: string): Promise<Account> {
    const [account] = await this.db.select().from(accounts).where(and(eq(accounts.id, accountId), eq(accounts.spaceId, spaceId)));
    if (!account) return this.privacy.accountNotFound(userId, spaceId, accountId, 'import', HttpStatus.BAD_REQUEST);
    if ((account.moneyKind !== 'bank' && account.moneyKind !== 'cash') || account.archivedAt) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_statement', 'A statement is imported into a bank or cash account.');
    }
    return account;
  }

  private async findLine(spaceId: string, id: string): Promise<StatementLine> {
    const [row] = await this.db.select().from(statementLines).where(and(eq(statementLines.id, id), eq(statementLines.spaceId, spaceId)));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'statement_line_not_found', 'No bank movement with this id in the business.');
    return row;
  }

  private async findReconciliation(spaceId: string, id: string): Promise<Reconciliation> {
    const [row] = await this.db.select().from(reconciliations).where(and(eq(reconciliations.id, id), eq(reconciliations.spaceId, spaceId)));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'reconciliation_not_found', 'No reconciliation with this id in the business.');
    return row;
  }

  private async todayOf(spaceId: string): Promise<string> {
    const [row] = await this.db.select({ timezone: spaces.timezone }).from(spaces).where(eq(spaces.id, spaceId));
    return this.today(row!.timezone);
  }

  private async business(userId: string, spaceId: string, action: 'ledger.post' | 'ledger.read') {
    const space = await this.spaces.requirePermission(userId, spaceId, action);
    if (space.kind !== 'business') throw new AppError(HttpStatus.CONFLICT, 'business_only', 'Statement import belongs to a business.');
    return space;
  }

  private today(timezone: string): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(this.clock.now());
  }
}

/**
 * US-110: who a movement is with, as far as its description says — accents, digits and punctuation dropped,
 * capitals, single spaces — so "Depósito cliente 0042" and "DEPOSITO CLIENTE 0043" are one counterparty.
 */
export function counterpartyOf(description: string): string {
  const letters = description
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
  return (letters || description.trim().toUpperCase()).slice(0, 200);
}
