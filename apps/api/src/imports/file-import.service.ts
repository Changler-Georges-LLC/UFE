import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { IMPORT_FALLBACK_PATHS, type ImportFallbackPath, type ImportFallbackReason, type ParseConfidence } from '@ufe/shared';
import { and, asc, eq, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { importBatches, importRows, journalEntries, journalLines, User } from '../db/schema';
import { ColumnMapping, COLUMNS, detectColumns, mappingComplete, parseTable, readTable, StatementFormatError } from '../business/statement-parser';
import { dbRefusal, isUniqueViolation } from '../ledger/ledger.service';
import { SpacesService } from '../spaces/spaces.service';
import { BatchView, batchView, NotebookRow, NotebookService, RowRefusal } from './notebook.service';
import { INSTITUTIONS, isSupported, matchTemplate, sameMapping, StatementTemplate, templateVersion } from './templates';

/** FR-123: the template that reads a mapped spreadsheet or bank CSV. */
export const SPREADSHEET_TEMPLATE = 'spreadsheet-v1';
/** FR-128: how many rows a single step writes; a 5,000-row file is ten steps, each one durable. */
export const CHUNK_ROWS = 500;
export const MAX_FILE_ROWS = 5000;

export interface FileInput {
  moneyAccountId: string;
  csv: string;
  fileName?: string;
  /** The person's own column choices; without them, the template or the header decides. */
  mapping?: ColumnMapping;
  /** US-117: who issued the statement — a registered institution, or `other`. Left out, the file is read as a plain CSV. */
  institution?: string;
}

/** FR-265: the registered version that read the file. */
export interface TemplateView {
  institution: string;
  name: string;
  version: number;
  status: StatementTemplate['status'];
  sample: boolean;
  templateVersion: string;
}

const templateView = (t: StatementTemplate): TemplateView => {
  const inst = INSTITUTIONS.find((i) => i.id === t.institution)!;
  return { institution: t.institution, name: inst.name, version: t.version, status: t.status, sample: inst.sample, templateVersion: templateVersion(t) };
};

export interface FilePreview {
  /** FR-265: the template that read the file, or null when it was read by a mapping. */
  template: TemplateView | null;
  /** FR-266: why no template read it, and the ways in that remain — said, not left to be guessed. */
  fallback: { reason: ImportFallbackReason; offers: ImportFallbackPath[] } | null;
  /** FR-268: what the import would record. Null until the file can be read. */
  confidence: ParseConfidence | null;
  /** FR-267: manual entry is offered whenever a line could not be read, or no template could read the file. */
  manualOffered: boolean;
  header: string[];
  mapping: ColumnMapping;
  mappingComplete: boolean;
  /** The first rows as they would be written, so a wrong mapping shows before anything is saved. */
  sample: (Omit<NotebookRow, 'categoryAccountId'> & { line: number })[];
  counts: { readable: number; new: number; alreadyRecorded: number; refused: number; unreadable: number; possibleDuplicates: number };
  /** FR-129: each unreadable line, named, with what it said — for the manual path. */
  unreadable: { line: number; reason: string; raw: string }[];
  /** Readable rows that will not be imported, and why: said before anything is written. */
  refused: { line: number; reason: RowRefusal }[];
  possibleDuplicates: { line: number; entryId: string; description: string }[];
}

const hash = (text: string) => createHash('sha256').update(text).digest('hex');

/**
 * US-061 / FR-121–FR-123, FR-128, FR-129, AC-11.3, AC-11.6, AC-11.7: a spreadsheet or bank file,
 * mapped column by column, previewed, then written in chunks the person can watch and resume. The
 * written count must come to the confirmed count before the import is called done.
 */
@Injectable()
export class FileImportService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly notebook: NotebookService,
  ) {}

  async preview(userId: string, spaceId: string, input: FileInput): Promise<FilePreview> {
    const space = await this.spaces.requirePermission(userId, spaceId, 'ledger.post');
    return (await this.assess(userId, spaceId, space.timezone, input)).preview;
  }

  /** Stages every confirmed row and writes the first chunk; the rest follow with `continue`. */
  async start(actor: User, spaceId: string, idempotencyKey: string, input: FileInput): Promise<BatchView> {
    const space = await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    const [replay] = await this.db.select().from(importBatches).where(and(eq(importBatches.spaceId, spaceId), eq(importBatches.idempotencyKey, idempotencyKey)));
    if (replay) return batchView(replay);
    const { preview, staged, keys, statuses, template } = await this.assess(actor.id, spaceId, space.timezone, input);
    if (!preview.mappingComplete) throw new AppError(HttpStatus.BAD_REQUEST, 'mapping_incomplete', 'Map a date, a description and an amount before importing.');

    let batchId: string;
    try {
      batchId = await this.db.transaction(async (tx) => {
        const now = this.clock.now();
        const already = statuses.filter((s) => s === 'already_recorded').length;
        const [batch] = await tx
          .insert(importBatches)
          .values({
            spaceId,
            // FR-268: a registered template's version and how much of the file it read, or the person's own mapping.
            source: template ? 'statement' : 'spreadsheet',
            templateVersion: template ? templateVersion(template) : SPREADSHEET_TEMPLATE,
            parseConfidence: preview.confidence!,
            moneyAccountId: input.moneyAccountId,
            status: 'running',
            fileName: input.fileName ?? null,
            fileHash: hash(input.csv),
            mapping: preview.mapping as Record<string, number>,
            unreadable: preview.unreadable,
            rowCount: staged.length,
            confirmedCount: staged.length - already,
            writtenCount: 0,
            alreadyRecordedCount: already,
            actorUserId: actor.id,
            idempotencyKey,
            createdAt: now,
          })
          .returning({ id: importBatches.id });
        // AC-11.3: a row the books already have is settled now, pointing to its entry; the rest wait their turn.
        const existing = new Map(
          (
            await tx
              .select({ id: journalEntries.id, key: journalEntries.idempotencyKey })
              .from(journalEntries)
              .where(and(eq(journalEntries.spaceId, spaceId), sql`${journalEntries.idempotencyKey} in (${sql.join(keys.length ? keys.map((k) => sql`${k}`) : [sql`''`], sql`, `)})`))
          ).map((r) => [r.key, r.id]),
        );
        for (let i = 0; i < staged.length; i += 1000) {
          await tx.insert(importRows).values(
            staged.slice(i, i + 1000).map((row, j) => {
              const n = i + j;
              const done = statuses[n] === 'already_recorded';
              return {
                batchId: batch!.id,
                rowNo: row.line,
                rowKey: keys[n]!,
                outcome: done ? ('already_recorded' as const) : ('pending' as const),
                data: done ? null : { date: row.date, description: row.description, amountMinor: row.amountMinor, direction: row.direction },
                entryId: done ? existing.get(keys[n]!)! : null,
              };
            }),
          );
        }
        return batch!.id;
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        const [winner] = await this.db.select().from(importBatches).where(and(eq(importBatches.spaceId, spaceId), eq(importBatches.idempotencyKey, idempotencyKey)));
        if (winner) return batchView(winner);
      }
      throw dbRefusal(err) ?? err;
    }
    return this.step(actor, spaceId, batchId);
  }

  /** FR-128: the next chunk. Safe to call again after any interruption: each chunk commits on its own. */
  async step(actor: User, spaceId: string, batchId: string): Promise<BatchView> {
    const space = await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    // Read before the transaction: inside it, the request's connection belongs to the transaction.
    const categories = await this.notebook.categoriesFor(spaceId);
    try {
      const batch = await this.db.transaction(async (tx) => {
        const [row] = await tx.select().from(importBatches).where(and(eq(importBatches.id, batchId), eq(importBatches.spaceId, spaceId))).for('update');
        if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'import_not_found', 'No import with this id in the space.');
        if (row.status === 'completed') return row;
        const pending = await tx
          .select()
          .from(importRows)
          .where(and(eq(importRows.batchId, row.id), eq(importRows.outcome, 'pending')))
          .orderBy(asc(importRows.rowNo))
          .limit(CHUNK_ROWS);
        // A few statements per chunk, not a few per row: a 5,000-row file stays quick.
        const found = pending.length
          ? new Map(
              (
                await tx
                  .select({ id: journalEntries.id, key: journalEntries.idempotencyKey })
                  .from(journalEntries)
                  .where(and(eq(journalEntries.spaceId, spaceId), sql`${journalEntries.idempotencyKey} in (${sql.join(pending.map((p) => sql`${p.rowKey}`), sql`, `)})`))
              ).map((r) => [r.key, r.id]),
            )
          : new Map<string, string>();
        const toWrite = pending.filter((p) => !found.has(p.rowKey));
        for (const p of toWrite) {
          if (!categories[p.data!.direction]) throw new AppError(HttpStatus.CONFLICT, 'category_missing', 'This space has no default category for that row.');
        }
        const now = this.clock.now();
        const created = toWrite.length
          ? await tx
              .insert(journalEntries)
              .values(
                toWrite.map((p) => ({
                  spaceId,
                  entryDate: p.data!.date,
                  description: p.data!.description,
                  currency: space.functionalCurrency,
                  source: 'import' as const,
                  idempotencyKey: p.rowKey,
                  requestHash: SPREADSHEET_TEMPLATE,
                  actorUserId: actor.id,
                  createdAt: now,
                })),
              )
              .returning({ id: journalEntries.id, key: journalEntries.idempotencyKey })
          : [];
        const entryOf = new Map(created.map((c) => [c.key, c.id]));
        if (toWrite.length) {
          // A file row carries no category: money in lands in other income (sales in a business), money out in other expenses.
          await tx.insert(journalLines).values(
            toWrite.flatMap((p) => {
              const d = p.data!;
              const into = d.direction === 'in';
              const category = categories[d.direction]!;
              const entryId = entryOf.get(p.rowKey)!;
              const amount = BigInt(d.amountMinor);
              return [
                { entryId, lineNo: 1, accountId: into ? row.moneyAccountId! : category, direction: 'debit' as const, amountMinor: amount },
                { entryId, lineNo: 2, accountId: into ? category : row.moneyAccountId!, direction: 'credit' as const, amountMinor: amount },
              ];
            }),
          );
        }
        if (pending.length) {
          const values = sql.join(
            pending.map((p) => {
              const already = found.get(p.rowKey);
              return sql`(${p.id}::uuid, ${already ? 'already_recorded' : 'written'}, ${already ?? entryOf.get(p.rowKey)!}::uuid)`;
            }),
            sql`, `,
          );
          await tx.execute(sql`
            update import_rows r set outcome = v.outcome, entry_id = v.entry_id, data = null
              from (values ${values}) as v(id, outcome, entry_id)
             where r.id = v.id
          `);
        }
        const written = toWrite.length;
        const already = pending.length - written;
        const writtenCount = row.writtenCount + written;
        const alreadyCount = row.alreadyRecordedCount + already;
        const [saved] = await tx
          .update(importBatches)
          .set({
            writtenCount,
            alreadyRecordedCount: alreadyCount,
            // A row found already written while the import ran was not written by it: confirmed shrinks, and it is said.
            confirmedCount: row.confirmedCount - already,
            status: writtenCount + alreadyCount === row.rowCount ? 'completed' : 'running',
          })
          .where(eq(importBatches.id, row.id))
          .returning();
        return saved!;
      });
      return batchView(batch);
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw dbRefusal(err) ?? err;
    }
  }

  async batch(userId: string, spaceId: string, batchId: string): Promise<BatchView> {
    await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const [row] = await this.db.select().from(importBatches).where(and(eq(importBatches.id, batchId), eq(importBatches.spaceId, spaceId)));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'import_not_found', 'No import with this id in the space.');
    return batchView(row);
  }

  private async assess(userId: string, spaceId: string, timezone: string, input: FileInput) {
    let table;
    try {
      table = readTable(input.csv);
    } catch (err) {
      if (err instanceof StatementFormatError) throw new AppError(HttpStatus.BAD_REQUEST, err.code, 'The file is empty.');
      throw err;
    }
    // US-117 / FR-265, FR-266: the institution's template reads the file when one matches its header; otherwise
    // the person maps the columns themselves, told why — and a template's reading the person changed is theirs.
    let template: StatementTemplate | null = null;
    let fallback: FilePreview['fallback'] = null;
    let templateMapping: ColumnMapping | null = null;
    if (input.institution !== undefined) {
      const offers = [...IMPORT_FALLBACK_PATHS];
      if (!isSupported(input.institution)) fallback = { reason: 'unsupported_institution', offers };
      else {
        const hit = matchTemplate(input.institution, table.header);
        if (!hit) fallback = { reason: 'format_not_recognised', offers };
        else if (!input.mapping || sameMapping(input.mapping, hit.mapping)) {
          template = hit.template;
          templateMapping = hit.mapping;
        }
      }
    }
    const mapping: ColumnMapping = templateMapping ?? input.mapping ?? detectColumns(table.header);
    for (const c of COLUMNS) {
      const i = mapping[c];
      if (i !== undefined && (i < 0 || i >= table.header.length)) throw new AppError(HttpStatus.BAD_REQUEST, 'mapping_invalid', 'A mapped column is not in the file.');
    }
    const complete = mappingComplete(mapping);
    const empty: FilePreview = {
      template: template && templateView(template),
      fallback,
      confidence: null,
      manualOffered: fallback !== null,
      header: table.header,
      mapping,
      mappingComplete: false,
      sample: [],
      counts: { readable: 0, new: 0, alreadyRecorded: 0, refused: 0, unreadable: 0, possibleDuplicates: 0 },
      unreadable: [],
      refused: [],
      possibleDuplicates: [],
    };
    if (!complete) return { preview: empty, staged: [], keys: [], statuses: [], template };
    const parsed = parseTable(table, mapping);
    if (parsed.rows.length + parsed.unreadable.length > MAX_FILE_ROWS) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'file_too_long', `A file holds at most ${MAX_FILE_ROWS} rows; split it by year.`);
    }
    const rows = parsed.rows.map((r) => ({
      line: r.line,
      date: r.postedOn,
      description: r.description,
      amountMinor: (r.amountMinor < 0n ? -r.amountMinor : r.amountMinor).toString(),
      direction: r.amountMinor < 0n ? ('out' as const) : ('in' as const),
    }));
    const { previews, keys } = await this.notebook.read(userId, spaceId, timezone, { moneyAccountId: input.moneyAccountId, rows });
    const keep = previews.map((p) => p.status !== 'refused');
    const staged = rows.filter((_, i) => keep[i]);
    return {
      preview: {
        template: template && templateView(template),
        fallback,
        confidence: (template ? (parsed.unreadable.length ? 'template_partial' : 'template_full') : 'mapped') satisfies ParseConfidence,
        manualOffered: fallback !== null || parsed.unreadable.length > 0,
        header: table.header,
        mapping,
        mappingComplete: true,
        sample: rows.slice(0, 20),
        counts: {
          readable: rows.length,
          new: previews.filter((p) => p.status === 'new').length,
          alreadyRecorded: previews.filter((p) => p.status === 'already_recorded').length,
          refused: previews.filter((p) => p.status === 'refused').length,
          unreadable: parsed.unreadable.length,
          possibleDuplicates: previews.filter((p) => p.possibleDuplicate).length,
        },
        unreadable: parsed.unreadable,
        refused: previews.filter((p) => p.status === 'refused').map((p) => ({ line: rows[p.row - 1]!.line, reason: p.reason! })),
        possibleDuplicates: previews
          .filter((p) => p.possibleDuplicate)
          .slice(0, 100)
          .map((p) => ({ line: rows[p.row - 1]!.line, entryId: p.possibleDuplicate!.entryId, description: p.possibleDuplicate!.description })),
      } satisfies FilePreview,
      staged,
      keys: keys.filter((_, i) => keep[i]),
      statuses: previews.filter((_, i) => keep[i]).map((p) => p.status),
      template,
    };
  }
}
