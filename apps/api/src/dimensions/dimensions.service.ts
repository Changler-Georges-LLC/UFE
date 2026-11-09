import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { type CommitmentState, DIMENSION_KINDS, type DimensionKind } from '@ufe/shared';
import { and, asc, desc, eq, inArray, or, sql } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { accounts, Commitment, commitments, dimensionBudgets, dimensionValues, journalEntries, journalLines, lineDimensions, supplierBills, suppliers, User } from '../db/schema';
import { lastDayOf } from '../fixed-assets/schedule';
import { isUniqueViolation } from '../ledger/ledger.service';
import { SpacesService } from '../spaces/spaces.service';

export interface ValueView {
  id: string;
  kind: DimensionKind;
  name: string;
  archived: boolean;
}

export interface ReportRow {
  /** Null: what no cost centre (or project) was given — kept, so the rows add up to the month's result. */
  valueId: string | null;
  incomeMinor: string;
  expenseMinor: string;
  resultMinor: string;
  budget: { incomeMinor: string; expenseMinor: string } | null;
  /** FR-280: open commitments expected this month — committed, not spent, and never a payable. */
  committedMinor: string;
  /** Budget left after what was spent and what is committed; null without a budget. */
  remainingMinor: string | null;
}

export interface CommitmentView {
  id: string;
  description: string;
  supplierId: string | null;
  supplierName: string | null;
  amountMinor: string;
  expectedOn: string;
  costCentreId: string | null;
  projectId: string | null;
  state: CommitmentState;
  billId: string | null;
  closedNote: string | null;
  closedAt: string | null;
}

export interface DimensionsView {
  month: string;
  values: ValueView[];
  report: Record<DimensionKind, { rows: ReportRow[]; totals: { incomeMinor: string; expenseMinor: string; resultMinor: string } }>;
  commitments: CommitmentView[];
}

export interface CommitmentInput {
  description: string;
  supplierId?: string;
  amountMinor: string;
  expectedOn: string;
  costCentreId?: string;
  projectId?: string;
}

/** Which kind each tag key sets. */
const KEY_OF: Record<DimensionKind, 'costCentreId' | 'projectId'> = { cost_centre: 'costCentreId', project: 'projectId' };

/**
 * E27 / US-121 / FR-279, FR-280: cost centres and projects on any entry, each with its own budget, and a
 * report of what each earned and spent against it — with commitments shown as committed, never as owed.
 */
@Injectable()
export class DimensionsService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
  ) {}

  async view(userId: string, spaceId: string, month: string): Promise<DimensionsView> {
    await this.business(userId, spaceId, 'ledger.read');
    const values = await this.db.select().from(dimensionValues).where(eq(dimensionValues.spaceId, spaceId)).orderBy(asc(dimensionValues.kind), asc(dimensionValues.name));
    const budgets = await this.db
      .select()
      .from(dimensionBudgets)
      .where(and(eq(dimensionBudgets.spaceId, spaceId), eq(dimensionBudgets.month, month)));
    const open = await this.db
      .select()
      .from(commitments)
      .where(and(eq(commitments.spaceId, spaceId), eq(commitments.state, 'open'), sql`to_char(${commitments.expectedOn}, 'YYYY-MM') = ${month}`));
    const report = {} as DimensionsView['report'];
    for (const kind of DIMENSION_KINDS) {
      // Every income and expense line of the month, with the value of this kind it was given, if any.
      const rows = (
        await this.db.execute(sql`
          select d.value_id as "valueId",
                 coalesce(sum(case when a.type = 'income' then (case when l.direction = 'credit' then l.amount_minor else -l.amount_minor end) end), 0)::text as income,
                 coalesce(sum(case when a.type = 'expense' then (case when l.direction = 'debit' then l.amount_minor else -l.amount_minor end) end), 0)::text as expense
            from journal_lines l
            join journal_entries e on e.id = l.entry_id
            join accounts a on a.id = l.account_id
            left join line_dimensions d on d.line_id = l.id and d.kind = ${kind}
           where e.space_id = ${spaceId} and a.type in ('income', 'expense')
             and e.entry_date between ${`${month}-01`}::date and ${lastDayOf(month)}::date
           group by d.value_id
        `)
      ).rows as { valueId: string | null; income: string; expense: string }[];
      const mine = values.filter((v) => v.kind === kind);
      const ids = [...mine.map((v) => v.id), ...(rows.some((r) => r.valueId === null) ? [null] : [])];
      const key = KEY_OF[kind];
      const out: ReportRow[] = ids.map((valueId) => {
        const r = rows.find((x) => x.valueId === valueId);
        const income = BigInt(r?.income ?? '0');
        const expense = BigInt(r?.expense ?? '0');
        const b = valueId ? budgets.find((x) => x.valueId === valueId) : undefined;
        const committed = valueId ? open.filter((c) => c[key] === valueId).reduce((s, c) => s + c.amountMinor, 0n) : 0n;
        return {
          valueId,
          incomeMinor: income.toString(),
          expenseMinor: expense.toString(),
          resultMinor: (income - expense).toString(),
          budget: b ? { incomeMinor: b.incomeMinor.toString(), expenseMinor: b.expenseMinor.toString() } : null,
          committedMinor: committed.toString(),
          remainingMinor: b ? (b.expenseMinor - expense - committed).toString() : null,
        };
      });
      const income = rows.reduce((s, r) => s + BigInt(r.income), 0n);
      const expense = rows.reduce((s, r) => s + BigInt(r.expense), 0n);
      // Archived values with nothing this month are kept off the report, and so is an untagged row that comes to nothing.
      report[kind] = {
        rows: out.filter((r) => {
          const moved = r.incomeMinor !== '0' || r.expenseMinor !== '0';
          if (r.valueId === null) return moved;
          return moved || r.budget !== null || r.committedMinor !== '0' || !mine.find((v) => v.id === r.valueId)!.archivedAt;
        }),
        totals: { incomeMinor: income.toString(), expenseMinor: expense.toString(), resultMinor: (income - expense).toString() },
      };
    }
    return {
      month,
      values: values.map((v) => ({ id: v.id, kind: v.kind, name: v.name, archived: v.archivedAt !== null })),
      report,
      commitments: await this.commitmentViews(spaceId),
    };
  }

  async createValue(actor: User, spaceId: string, input: { kind: DimensionKind; name: string }): Promise<ValueView> {
    await this.business(actor.id, spaceId, 'ledger.post');
    try {
      const [v] = await this.db.insert(dimensionValues).values({ spaceId, kind: input.kind, name: input.name.trim(), actorUserId: actor.id, createdAt: this.clock.now() }).returning();
      return { id: v!.id, kind: v!.kind, name: v!.name, archived: false };
    } catch (err) {
      if (isUniqueViolation(err)) throw new AppError(HttpStatus.CONFLICT, 'name_taken', 'There is already one by that name.');
      throw err;
    }
  }

  /** Archived, never deleted: what was tagged with it stays tagged, and its history still reports. */
  async setArchived(actor: User, spaceId: string, valueId: string, archived: boolean): Promise<ValueView> {
    await this.business(actor.id, spaceId, 'ledger.post');
    const v = await this.value(spaceId, valueId);
    const [saved] = await this.db
      .update(dimensionValues)
      .set({ archivedAt: archived ? (v.archivedAt ?? this.clock.now()) : null })
      .where(eq(dimensionValues.id, v.id))
      .returning();
    return { id: saved!.id, kind: saved!.kind, name: saved!.name, archived: saved!.archivedAt !== null };
  }

  /** FR-279: a value's own budget for a month — set, or changed; a plan, not a record. */
  async setBudget(actor: User, spaceId: string, valueId: string, input: { month: string; expenseMinor: string; incomeMinor: string }): Promise<void> {
    await this.business(actor.id, spaceId, 'ledger.post');
    await this.value(spaceId, valueId);
    const now = this.clock.now();
    await this.db
      .insert(dimensionBudgets)
      .values({ spaceId, valueId, month: input.month, expenseMinor: BigInt(input.expenseMinor), incomeMinor: BigInt(input.incomeMinor), actorUserId: actor.id, updatedAt: now })
      .onConflictDoUpdate({
        target: [dimensionBudgets.valueId, dimensionBudgets.month],
        set: { expenseMinor: BigInt(input.expenseMinor), incomeMinor: BigInt(input.incomeMinor), actorUserId: actor.id, updatedAt: now },
      });
  }

  /**
   * FR-279: puts an entry's income and expense lines in a cost centre and a project — or takes them out
   * (null). Its reversal, if it has one, goes with it, so a corrected entry nets to zero where it was.
   * The amounts never change: the ledger is untouched.
   */
  async tagEntry(actor: User, spaceId: string, entryId: string, input: { costCentreId?: string | null; projectId?: string | null }): Promise<{ lines: number }> {
    await this.business(actor.id, spaceId, 'ledger.post');
    const [entry] = await this.db
      .select()
      .from(journalEntries)
      .where(and(eq(journalEntries.id, entryId), eq(journalEntries.spaceId, spaceId)));
    if (!entry) throw new AppError(HttpStatus.NOT_FOUND, 'entry_not_found', 'No entry with this id in the space.');
    const pair = await this.db
      .select({ id: journalEntries.id })
      .from(journalEntries)
      .where(and(eq(journalEntries.spaceId, spaceId), or(eq(journalEntries.id, entry.reversesEntryId ?? entry.id), eq(journalEntries.reversesEntryId, entry.id))));
    const entryIds = [...new Set([entry.id, ...pair.map((p) => p.id)])];
    const lines = await this.db
      .select({ id: journalLines.id })
      .from(journalLines)
      .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
      .where(and(inArray(journalLines.entryId, entryIds), inArray(accounts.type, ['income', 'expense'])));
    if (lines.length === 0) throw new AppError(HttpStatus.BAD_REQUEST, 'nothing_to_tag', 'This entry has no income or expense to put in a cost centre or project.');
    const changes: [DimensionKind, string | null][] = [];
    for (const kind of DIMENSION_KINDS) {
      const v = input[KEY_OF[kind]];
      if (v === undefined) continue;
      if (v !== null) {
        const value = await this.value(spaceId, v);
        if (value.kind !== kind) throw new AppError(HttpStatus.BAD_REQUEST, 'dimension_kind_mismatch', 'That is not a value of this kind.', { kind });
        if (value.archivedAt) throw new AppError(HttpStatus.CONFLICT, 'dimension_archived', 'That one is archived; bring it back to use it.');
      }
      changes.push([kind, v]);
    }
    await this.db.transaction(async (tx) => {
      const now = this.clock.now();
      for (const [kind, valueId] of changes) {
        const ids = lines.map((l) => l.id);
        if (valueId === null) {
          await tx.delete(lineDimensions).where(and(inArray(lineDimensions.lineId, ids), eq(lineDimensions.kind, kind)));
          continue;
        }
        await tx
          .insert(lineDimensions)
          .values(ids.map((lineId) => ({ spaceId, lineId, kind, valueId, actorUserId: actor.id, assignedAt: now })))
          .onConflictDoUpdate({ target: [lineDimensions.lineId, lineDimensions.kind], set: { valueId, actorUserId: actor.id, assignedAt: now } });
      }
    });
    return { lines: lines.length };
  }

  /** FR-280: an order placed or a job agreed — tracked, budgeted against, and moving no balance. */
  async createCommitment(actor: User, spaceId: string, idempotencyKey: string, input: CommitmentInput): Promise<CommitmentView> {
    await this.business(actor.id, spaceId, 'ledger.post');
    const [replay] = await this.db
      .select()
      .from(commitments)
      .where(and(eq(commitments.spaceId, spaceId), eq(commitments.idempotencyKey, idempotencyKey)));
    if (replay) return (await this.commitmentViews(spaceId, [replay.id]))[0]!;
    if (!input.costCentreId && !input.projectId) throw new AppError(HttpStatus.BAD_REQUEST, 'dimension_required', 'Say which cost centre or project it is for.');
    for (const kind of DIMENSION_KINDS) {
      const id = input[KEY_OF[kind]];
      if (!id) continue;
      const v = await this.value(spaceId, id);
      if (v.kind !== kind) throw new AppError(HttpStatus.BAD_REQUEST, 'dimension_kind_mismatch', 'That is not a value of this kind.', { kind });
      if (v.archivedAt) throw new AppError(HttpStatus.CONFLICT, 'dimension_archived', 'That one is archived; bring it back to use it.');
    }
    if (input.supplierId) {
      const [s] = await this.db
        .select({ id: suppliers.id })
        .from(suppliers)
        .where(and(eq(suppliers.id, input.supplierId), eq(suppliers.spaceId, spaceId)));
      if (!s) throw new AppError(HttpStatus.BAD_REQUEST, 'supplier_not_found', 'No such supplier in this business.');
    }
    try {
      const [c] = await this.db
        .insert(commitments)
        .values({
          spaceId,
          description: input.description.trim(),
          supplierId: input.supplierId ?? null,
          amountMinor: BigInt(input.amountMinor),
          expectedOn: input.expectedOn,
          costCentreId: input.costCentreId ?? null,
          projectId: input.projectId ?? null,
          actorUserId: actor.id,
          idempotencyKey,
          createdAt: this.clock.now(),
        })
        .returning({ id: commitments.id });
      return (await this.commitmentViews(spaceId, [c!.id]))[0]!;
    } catch (err) {
      if (isUniqueViolation(err)) return this.createCommitment(actor, spaceId, idempotencyKey, input);
      throw err;
    }
  }

  /** FR-280: the bill came (linked, when it is in UFE) or the order was called off. Either way, it is no longer committed. */
  async closeCommitment(actor: User, spaceId: string, id: string, input: { outcome: 'billed' | 'cancelled'; billId?: string; note?: string }): Promise<CommitmentView> {
    await this.business(actor.id, spaceId, 'ledger.post');
    const [c] = await this.db
      .select()
      .from(commitments)
      .where(and(eq(commitments.id, id), eq(commitments.spaceId, spaceId)));
    if (!c) throw new AppError(HttpStatus.NOT_FOUND, 'commitment_not_found', 'No such commitment in this business.');
    if (c.state !== 'open') throw new AppError(HttpStatus.CONFLICT, 'commitment_closed', 'This commitment is already closed.');
    if (input.billId) {
      if (input.outcome !== 'billed') throw new AppError(HttpStatus.BAD_REQUEST, 'bill_only_when_billed', 'Only a billed commitment points at a bill.');
      const [bill] = await this.db
        .select({ id: supplierBills.id })
        .from(supplierBills)
        .where(and(eq(supplierBills.id, input.billId), eq(supplierBills.spaceId, spaceId)));
      if (!bill) throw new AppError(HttpStatus.BAD_REQUEST, 'bill_not_found', 'No such bill in this business.');
    }
    const [saved] = await this.db
      .update(commitments)
      .set({ state: input.outcome, billId: input.billId ?? null, closedNote: input.note?.trim() || null, closedAt: this.clock.now() })
      .where(and(eq(commitments.id, id), eq(commitments.state, 'open')))
      .returning({ id: commitments.id });
    if (!saved) throw new AppError(HttpStatus.CONFLICT, 'commitment_closed', 'This commitment is already closed.');
    return (await this.commitmentViews(spaceId, [id]))[0]!;
  }

  private async commitmentViews(spaceId: string, ids?: string[]): Promise<CommitmentView[]> {
    const rows = await this.db
      .select({ c: commitments, supplierName: suppliers.name })
      .from(commitments)
      .leftJoin(suppliers, eq(suppliers.id, commitments.supplierId))
      .where(and(eq(commitments.spaceId, spaceId), ...(ids ? [inArray(commitments.id, ids)] : [])))
      .orderBy(asc(commitments.state), desc(commitments.expectedOn), asc(commitments.createdAt));
    return rows.map(({ c, supplierName }: { c: Commitment; supplierName: string | null }) => ({
      id: c.id,
      description: c.description,
      supplierId: c.supplierId,
      supplierName,
      amountMinor: c.amountMinor.toString(),
      expectedOn: c.expectedOn,
      costCentreId: c.costCentreId,
      projectId: c.projectId,
      state: c.state,
      billId: c.billId,
      closedNote: c.closedNote,
      closedAt: c.closedAt?.toISOString() ?? null,
    }));
  }

  private async value(spaceId: string, id: string) {
    const [v] = await this.db
      .select()
      .from(dimensionValues)
      .where(and(eq(dimensionValues.id, id), eq(dimensionValues.spaceId, spaceId)));
    if (!v) throw new AppError(HttpStatus.NOT_FOUND, 'dimension_not_found', 'No such cost centre or project in this business.');
    return v;
  }

  private async business(userId: string, spaceId: string, action: 'ledger.post' | 'ledger.read') {
    const space = await this.spaces.requirePermission(userId, spaceId, action);
    if (space.kind !== 'business') throw new AppError(HttpStatus.CONFLICT, 'business_only', 'Cost centres and projects belong to a business.');
    return space;
  }
}
