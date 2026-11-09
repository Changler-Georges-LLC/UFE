import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { ParseConfidence } from '@ufe/shared';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { Privacy } from '../db/privacy';
import { Account, accounts, ImportBatch, importBatches, importRows, journalEntries, journalLines, User } from '../db/schema';
import { dbRefusal, isControlAccount, isUniqueViolation } from '../ledger/ledger.service';
import { SpacesService } from '../spaces/spaces.service';
import { parseTemplateVersion } from './templates';

/** FR-123: which reading of a notebook page made these rows. */
export const NOTEBOOK_TEMPLATE = 'notebook-v1';

export interface NotebookRow {
  date: string;
  description: string;
  amountMinor: string;
  direction: 'in' | 'out';
  categoryAccountId?: string;
}

export interface NotebookInput {
  moneyAccountId: string;
  rows: NotebookRow[];
}

export type RowRefusal = 'date_in_future' | 'period_locked' | 'category_not_found' | 'category_mismatch' | 'category_missing';

export interface RowPreview {
  /** 1-based, as the person sees the page. */
  row: number;
  status: 'new' | 'already_recorded' | 'refused';
  reason: RowRefusal | null;
  /** FR-122: an entry already in the books on that day, for that amount, in that account — maybe the same movement. */
  possibleDuplicate: { entryId: string; description: string } | null;
  categoryAccountId: string | null;
}

export interface NotebookPreview {
  rows: RowPreview[];
  counts: { new: number; alreadyRecorded: number; refused: number; possibleDuplicates: number };
}

export interface BatchView {
  id: string;
  source: string;
  status: 'running' | 'completed';
  templateVersion: string;
  /** FR-268: how sure the reading was. */
  parseConfidence: ParseConfidence;
  /** US-117: the registered template behind `templateVersion`, when one read the file. */
  template: { institution: string; version: number } | null;
  moneyAccountId: string | null;
  fileName: string | null;
  rowCount: number;
  confirmedCount: number;
  writtenCount: number;
  alreadyRecordedCount: number;
  /** FR-128: rows done of rows staged, so progress can be shown and a stopped import resumed. */
  progress: { done: number; total: number };
  unreadable: { line: number; reason: string; raw: string }[];
  createdAt: string;
}

export const batchView = (b: ImportBatch): BatchView => ({
  id: b.id,
  source: b.source,
  status: b.status,
  templateVersion: b.templateVersion,
  parseConfidence: b.parseConfidence,
  template: parseTemplateVersion(b.templateVersion),
  moneyAccountId: b.moneyAccountId,
  fileName: b.fileName,
  rowCount: b.rowCount,
  confirmedCount: b.confirmedCount,
  writtenCount: b.writtenCount,
  alreadyRecordedCount: b.alreadyRecordedCount,
  progress: { done: b.writtenCount + b.alreadyRecordedCount, total: b.rowCount },
  unreadable: b.unreadable,
  createdAt: b.createdAt.toISOString(),
});

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');

/**
 * FR-122 / AC-11.3: one key per row, the same however often the page is brought in. Two identical
 * lines on one page (two RD$50 coffees on a day) stay two, told apart by their occurrence.
 */
export function notebookKeys(spaceId: string, moneyAccountId: string, rows: NotebookRow[]): string[] {
  const seen = new Map<string, number>();
  return rows.map((r) => {
    const base = JSON.stringify([spaceId, moneyAccountId, r.date, r.direction, r.amountMinor, fold(r.description)]);
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return `notebook:${createHash('sha256').update(`${base}#${n}`).digest('hex')}`;
  });
}

/**
 * US-060 / FR-121, FR-122, FR-123: a page of a paper notebook, typed in. It is previewed first —
 * new, already recorded, refused, possible duplicate — and only then written, all at once or not at
 * all. Bringing the same page in twice writes nothing the second time.
 */
@Injectable()
export class NotebookService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly privacy: Privacy,
  ) {}

  async preview(userId: string, spaceId: string, input: NotebookInput): Promise<NotebookPreview> {
    const space = await this.spaces.requirePermission(userId, spaceId, 'ledger.post');
    const { previews } = await this.read(userId, spaceId, space.timezone, input);
    return this.summarise(previews);
  }

  /** Writes every new row in one transaction; with any row refused, writes none and says which. */
  async commit(actor: User, spaceId: string, idempotencyKey: string, input: NotebookInput): Promise<{ batch: BatchView; preview: NotebookPreview }> {
    const space = await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    const [replay] = await this.db.select().from(importBatches).where(and(eq(importBatches.spaceId, spaceId), eq(importBatches.idempotencyKey, idempotencyKey)));
    if (replay) return { batch: batchView(replay), preview: this.summarise((await this.read(actor.id, spaceId, space.timezone, input)).previews) };

    const { previews, money, keys, categories } = await this.read(actor.id, spaceId, space.timezone, input);
    const refused = previews.filter((p) => p.status === 'refused');
    if (refused.length > 0) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'rows_refused', 'Some rows cannot be written; nothing was saved.', {
        rows: refused.map((r) => ({ row: r.row, reason: r.reason })),
      });
    }
    try {
      const batch = await this.db.transaction(async (tx) => {
        const now = this.clock.now();
        const outcomes: { rowNo: number; rowKey: string; outcome: 'written' | 'already_recorded'; entryId: string }[] = [];
        for (const [i, row] of input.rows.entries()) {
          const key = keys[i]!;
          if (previews[i]!.status === 'already_recorded') {
            const [existing] = await tx.select({ id: journalEntries.id }).from(journalEntries).where(and(eq(journalEntries.spaceId, spaceId), eq(journalEntries.idempotencyKey, key)));
            outcomes.push({ rowNo: i + 1, rowKey: key, outcome: 'already_recorded', entryId: existing!.id });
            continue;
          }
          const amount = BigInt(row.amountMinor);
          const category = categories[i]!;
          const into = row.direction === 'in';
          const [entry] = await tx
            .insert(journalEntries)
            .values({
              spaceId,
              entryDate: row.date,
              description: row.description.trim(),
              currency: space.functionalCurrency,
              source: 'import',
              idempotencyKey: key,
              requestHash: NOTEBOOK_TEMPLATE,
              actorUserId: actor.id,
              createdAt: now,
            })
            .returning({ id: journalEntries.id });
          await tx.insert(journalLines).values([
            { entryId: entry!.id, lineNo: 1, accountId: into ? money.id : category.id, direction: 'debit', amountMinor: amount },
            { entryId: entry!.id, lineNo: 2, accountId: into ? category.id : money.id, direction: 'credit', amountMinor: amount },
          ]);
          outcomes.push({ rowNo: i + 1, rowKey: key, outcome: 'written', entryId: entry!.id });
        }
        const written = outcomes.filter((o) => o.outcome === 'written').length;
        const [saved] = await tx
          .insert(importBatches)
          .values({
            spaceId,
            source: 'notebook',
            templateVersion: NOTEBOOK_TEMPLATE,
            parseConfidence: 'typed',
            moneyAccountId: money.id,
            rowCount: input.rows.length,
            confirmedCount: written,
            writtenCount: written,
            alreadyRecordedCount: input.rows.length - written,
            actorUserId: actor.id,
            idempotencyKey,
            createdAt: now,
          })
          .returning();
        if (outcomes.length > 0) await tx.insert(importRows).values(outcomes.map((o) => ({ batchId: saved!.id, ...o })));
        return saved!;
      });
      return { batch: batchView(batch), preview: this.summarise(previews) };
    } catch (err) {
      if (err instanceof AppError) throw err;
      if (isUniqueViolation(err)) {
        const [winner] = await this.db.select().from(importBatches).where(and(eq(importBatches.spaceId, spaceId), eq(importBatches.idempotencyKey, idempotencyKey)));
        if (winner) return { batch: batchView(winner), preview: this.summarise(previews) };
      }
      throw dbRefusal(err) ?? err;
    }
  }

  async batches(userId: string, spaceId: string): Promise<BatchView[]> {
    await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    // A batch into an account the reader cannot see is not theirs to see either (US-033).
    const rows = await this.db
      .select({ batch: importBatches })
      .from(importBatches)
      .innerJoin(accounts, eq(accounts.id, importBatches.moneyAccountId))
      .where(eq(importBatches.spaceId, spaceId))
      .orderBy(desc(importBatches.createdAt))
      .limit(20);
    return rows.map((r) => batchView(r.batch));
  }

  /** The accounts a row with no category lands in: other income (sales in a business) and other expenses. */
  async categoriesFor(spaceId: string): Promise<{ in: string | null; out: string | null }> {
    const chart = await this.db.select().from(accounts).where(eq(accounts.spaceId, spaceId));
    const byKey = (key: string) => chart.find((a) => a.templateKey === key && !a.archivedAt)?.id ?? null;
    return { in: byKey('other_income') ?? byKey('sales'), out: byKey('other_expense') };
  }

  private summarise(previews: RowPreview[]): NotebookPreview {
    return {
      rows: previews,
      counts: {
        new: previews.filter((p) => p.status === 'new').length,
        alreadyRecorded: previews.filter((p) => p.status === 'already_recorded').length,
        refused: previews.filter((p) => p.status === 'refused').length,
        possibleDuplicates: previews.filter((p) => p.possibleDuplicate).length,
      },
    };
  }

  /** Each row judged, nothing written: shared by the notebook and file paths (US-061), so both decide alike. */
  async read(userId: string, spaceId: string, timezone: string, input: NotebookInput) {
    const chart = await this.db.select().from(accounts).where(eq(accounts.spaceId, spaceId));
    const money = chart.find((a) => a.id === input.moneyAccountId);
    if (!money) return this.privacy.accountNotFound(userId, spaceId, input.moneyAccountId, 'import', HttpStatus.BAD_REQUEST);
    if (!money.moneyKind || money.archivedAt || money.isGroup) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_money', 'A notebook page records money in or out of a money account.');
    }
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(this.clock.now());
    const [lock] = await this.db.execute(sql`select ufe_locked_through(${spaceId}::uuid)::text as through`).then((r) => r.rows as { through: string | null }[]);
    const lockedThrough = lock?.through ?? null;
    const byKey = (key: string) => chart.find((a) => a.templateKey === key && !a.archivedAt);
    const fallback = { in: byKey('other_income') ?? byKey('sales'), out: byKey('other_expense') };
    const keys = notebookKeys(spaceId, money.id, input.rows);

    const recorded =
      keys.length === 0
        ? new Set<string>()
        : new Set(
            (
              await this.db
                .select({ key: journalEntries.idempotencyKey })
                .from(journalEntries)
                .where(and(eq(journalEntries.spaceId, spaceId), inArray(journalEntries.idempotencyKey, keys)))
            ).map((r) => r.key),
          );
    const dates = [...new Set(input.rows.map((r) => r.date))];
    const sameDay =
      dates.length === 0
        ? []
        : await this.db.execute(sql`
            select e.id, e.entry_date::text as date, e.description, e.idempotency_key,
                   sum(case when l.direction = 'debit' then l.amount_minor else -l.amount_minor end)::text as net
              from journal_entries e join journal_lines l on l.entry_id = e.id
             where e.space_id = ${spaceId} and l.account_id = ${money.id} and e.entry_date::text in (${sql.join(
               dates.map((d) => sql`${d}`),
               sql`, `,
             )})
             group by e.id
          `).then((r) => r.rows as { id: string; date: string; description: string; idempotency_key: string; net: string }[]);

    // Indexed once, so a 5,000-row file is checked in one pass, not row against row (US-061).
    const ownKeys = new Set(keys);
    const twins = new Map<string, { id: string; description: string }>();
    for (const e of sameDay) {
      if (ownKeys.has(e.idempotency_key)) continue;
      const k = `${e.date}|${BigInt(e.net)}`;
      if (!twins.has(k)) twins.set(k, { id: e.id, description: e.description });
    }
    const categories: Account[] = [];
    const previews: RowPreview[] = input.rows.map((row, i) => {
      const key = keys[i]!;
      const chosen = row.categoryAccountId ? chart.find((a) => a.id === row.categoryAccountId) : fallback[row.direction];
      categories.push(chosen!);
      const refuse = (reason: RowRefusal): RowPreview => ({ row: i + 1, status: 'refused', reason, possibleDuplicate: null, categoryAccountId: chosen?.id ?? null });
      if (recorded.has(key)) return { row: i + 1, status: 'already_recorded', reason: null, possibleDuplicate: null, categoryAccountId: chosen?.id ?? null };
      if (row.date > today) return refuse('date_in_future');
      if (lockedThrough && row.date <= lockedThrough) return refuse('period_locked');
      if (row.categoryAccountId && !chosen) return refuse('category_not_found');
      if (!chosen) return refuse('category_missing');
      // Money in lands in income; money out in spending, a debt or another of the owner's accounts.
      const fits =
        !chosen.isGroup &&
        !chosen.archivedAt &&
        chosen.id !== money.id &&
        !isControlAccount(chosen) &&
        (row.direction === 'in' ? chosen.type !== 'expense' : chosen.type !== 'income');
      if (!fits) return refuse('category_mismatch');
      const signed = row.direction === 'in' ? BigInt(row.amountMinor) : -BigInt(row.amountMinor);
      const twin = twins.get(`${row.date}|${signed}`);
      return { row: i + 1, status: 'new', reason: null, possibleDuplicate: twin ? { entryId: twin.id, description: twin.description } : null, categoryAccountId: chosen.id };
    });
    return { previews, money, keys, categories };
  }
}
