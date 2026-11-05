import { createHash } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gte, inArray, lte } from 'drizzle-orm';
import { allocate } from '../common/allocate';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import {
  accounts,
  documents,
  journalEntries,
  journalLines,
  refundLines,
  refunds,
  Spend,
  spendAttachments,
  spendLines,
  spends,
  User,
} from '../db/schema';
import { MAX_DOCUMENT_BYTES, sniffType } from '../documents/document-types';
import { dbRefusal, isUniqueViolation } from '../ledger/ledger.service';
import { mergeTargets } from '../ledger/merge';
import { SpacesService } from '../spaces/spaces.service';

/** Each line names a category and either its amount or its share; one way or the other for all lines. */
export interface SpendInput {
  payee?: string;
  spentOn: string;
  paymentAccountId: string;
  totalMinor: string;
  lines: { categoryAccountId: string; amountMinor?: string; weight?: number }[];
  note?: string;
}

export interface DocumentView {
  id: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  sha256: string;
}

export interface SpendView {
  id: string;
  payee: string | null;
  spentOn: string;
  paymentAccountId: string;
  totalMinor: string;
  note: string | null;
  lines: { lineNo: number; categoryAccountId: string; amountMinor: string }[];
  receipts: DocumentView[];
  /** US-021: what has come back for this purchase so far, reversed refunds left out. */
  refundedMinor: string;
  refunds: { id: string; refundedOn: string; totalMinor: string; reversalEntryId: string | null }[];
  entryId: string;
  reversalEntryId: string | null;
  createdAt: string;
}

export interface CategoryMonth {
  month: string;
  /** Net of refunds: spent less what came back in the month (FR-044). */
  totalMinor: string;
  categories: { categoryAccountId: string; amountMinor: string; spentMinor: string; refundedMinor: string; count: number }[];
}

function spendHash(input: SpendInput): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        'spend',
        input.payee ?? null,
        input.spentOn,
        input.paymentAccountId,
        input.totalMinor,
        input.lines.map((l) => [l.categoryAccountId, l.amountMinor ?? null, l.weight ?? null]),
        input.note ?? null,
      ]),
    )
    .digest('hex');
}

/**
 * US-020 / FR-042, FR-043. A purchase recorded with what it was for: one category, or one amount
 * split across several. A split by shares is allocated with largest-remainder so the parts sum
 * exactly to the total (AC-04.3, INV-14); a split by amounts must already sum to it. A receipt can be
 * attached as evidence, stored once by its content (FR-124).
 */
@Injectable()
export class SpendingService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
  ) {}

  /**
   * `alongside` runs in the same transaction once the purchase exists — US-023 uses it to mark an
   * obligation's instance paid in the commit that posts the payment. It does not run on a replay.
   */
  async record(
    actor: User,
    spaceId: string,
    idempotencyKey: string,
    input: SpendInput,
    alongside?: (tx: Parameters<Parameters<Database['transaction']>[0]>[0], spendId: string) => Promise<void>,
  ): Promise<SpendView> {
    const space = await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    const hash = spendHash(input);
    const [replay] = await this.db
      .select()
      .from(spends)
      .where(and(eq(spends.spaceId, spaceId), eq(spends.idempotencyKey, idempotencyKey)));
    if (replay) return this.replayOrConflict(replay, hash);

    const total = BigInt(input.totalMinor);
    const parts = splitTotal(total, input.lines);
    const chart = await this.db.select().from(accounts).where(eq(accounts.spaceId, spaceId));
    const byId = new Map(chart.map((a) => [a.id, a]));
    const payment = byId.get(input.paymentAccountId);
    if (!payment) throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_found', 'Unknown account for this space.');
    if (!payment.moneyKind) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_money', 'A purchase is paid from cash, a bank or a card.');
    }
    const seen = new Set<string>();
    for (const line of input.lines) {
      const category = byId.get(line.categoryAccountId);
      if (!category) throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_found', 'Unknown account for this space.');
      if (category.type !== 'expense') {
        throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_expense', 'What a purchase was for is an expense category.', {
          accountId: category.id,
        });
      }
      if (seen.has(category.id)) {
        throw new AppError(HttpStatus.BAD_REQUEST, 'duplicate_category', 'Each category appears once in a split.', {
          accountId: category.id,
        });
      }
      seen.add(category.id);
    }
    for (const a of [payment, ...input.lines.map((l) => byId.get(l.categoryAccountId)!)]) {
      if (a.isGroup || a.archivedAt) {
        throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_postable', 'This account cannot receive entries.', {
          accountId: a.id,
        });
      }
    }

    try {
      const id = await this.db.transaction(async (tx) => {
        const [entry] = await tx
          .insert(journalEntries)
          .values({
            spaceId,
            entryDate: input.spentOn,
            description: input.payee ? `Gasto · ${input.payee}` : 'Gasto',
            currency: space.functionalCurrency,
            source: 'manual',
            idempotencyKey: `${idempotencyKey}:spend`,
            requestHash: hash,
            actorUserId: actor.id,
            createdAt: this.clock.now(),
          })
          .returning({ id: journalEntries.id });
        // Dr each category · Cr the account it was paid from.
        await tx.insert(journalLines).values([
          ...input.lines.map((l, i) => ({
            entryId: entry!.id,
            lineNo: i + 1,
            accountId: l.categoryAccountId,
            direction: 'debit' as const,
            amountMinor: parts[i]!,
          })),
          {
            entryId: entry!.id,
            lineNo: input.lines.length + 1,
            accountId: payment.id,
            direction: 'credit' as const,
            amountMinor: total,
          },
        ]);
        const [spend] = await tx
          .insert(spends)
          .values({
            spaceId,
            payee: input.payee ?? null,
            spentOn: input.spentOn,
            paymentAccountId: payment.id,
            totalMinor: total,
            note: input.note ?? null,
            entryId: entry!.id,
            actorUserId: actor.id,
            idempotencyKey,
            requestHash: hash,
            createdAt: this.clock.now(),
          })
          .returning({ id: spends.id });
        await tx.insert(spendLines).values(
          input.lines.map((l, i) => ({
            spendId: spend!.id,
            lineNo: i + 1,
            categoryAccountId: l.categoryAccountId,
            amountMinor: parts[i]!,
          })),
        );
        if (alongside) await alongside(tx, spend!.id);
        return spend!.id;
      });
      return (await this.views([id]))[0]!;
    } catch (err) {
      if (isUniqueViolation(err)) {
        const [winner] = await this.db
          .select()
          .from(spends)
          .where(and(eq(spends.spaceId, spaceId), eq(spends.idempotencyKey, idempotencyKey)));
        if (winner) return this.replayOrConflict(winner, hash);
      }
      throw dbRefusal(err) ?? err;
    }
  }

  async list(userId: string, spaceId: string, limit: number): Promise<SpendView[]> {
    await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const rows = await this.db
      .select({ id: spends.id })
      .from(spends)
      .where(eq(spends.spaceId, spaceId))
      .orderBy(desc(spends.spentOn), desc(spends.createdAt))
      .limit(limit);
    return this.views(rows.map((r) => r.id));
  }

  async get(userId: string, spaceId: string, spendId: string): Promise<SpendView> {
    await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    await this.requireSpend(spaceId, spendId);
    return (await this.views([spendId]))[0]!;
  }

  /**
   * What a month's purchases were for, by category, largest first, net of the month's refunds —
   * a refund lowers its category, it is never income (AC-04.4). Reversed records are left out.
   */
  async month(userId: string, spaceId: string, month?: string): Promise<CategoryMonth> {
    const space = await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const m = month ?? new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(this.clock.now()).slice(0, 7);
    const [y, mo] = m.split('-').map(Number) as [number, number];
    const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
    const [rows, refundRows] = await Promise.all([
      this.db
        .select({ id: spends.id, entryId: spends.entryId })
        .from(spends)
        .where(and(eq(spends.spaceId, spaceId), gte(spends.spentOn, `${m}-01`), lte(spends.spentOn, `${m}-${last}`))),
      this.db
        .select({ id: refunds.id, entryId: refunds.entryId })
        .from(refunds)
        .where(and(eq(refunds.spaceId, spaceId), gte(refunds.refundedOn, `${m}-01`), lte(refunds.refundedOn, `${m}-${last}`))),
    ]);
    const reversed = await this.reversedEntries([...rows.map((r) => r.entryId), ...refundRows.map((r) => r.entryId)]);
    const live = rows.filter((r) => !reversed.has(r.entryId)).map((r) => r.id);
    const liveRefunds = refundRows.filter((r) => !reversed.has(r.entryId)).map((r) => r.id);
    const [lines, backLines] = await Promise.all([
      live.length ? this.db.select().from(spendLines).where(inArray(spendLines.spendId, live)) : [],
      liveRefunds.length ? this.db.select().from(refundLines).where(inArray(refundLines.refundId, liveRefunds)) : [],
    ]);
    // DEV-027: a merged category's lines count as the category it joined.
    const target = await mergeTargets(this.db, spaceId);
    const byCategory = new Map<string, { spent: bigint; back: bigint; count: number }>();
    const slot = (id: string) => byCategory.get(id) ?? { spent: 0n, back: 0n, count: 0 };
    for (const l of lines) {
      const id = target(l.categoryAccountId);
      const c = slot(id);
      c.spent += l.amountMinor;
      c.count++;
      byCategory.set(id, c);
    }
    for (const l of backLines) {
      const id = target(l.categoryAccountId);
      const c = slot(id);
      c.back += l.amountMinor;
      byCategory.set(id, c);
    }
    const net = (c: { spent: bigint; back: bigint }) => c.spent - c.back;
    const categories = [...byCategory.entries()]
      .sort((a, b) => (net(b[1]) > net(a[1]) ? 1 : net(b[1]) < net(a[1]) ? -1 : 0))
      .map(([id, c]) => ({
        categoryAccountId: id,
        amountMinor: net(c).toString(),
        spentMinor: c.spent.toString(),
        refundedMinor: c.back.toString(),
        count: c.count,
      }));
    return {
      month: m,
      totalMinor: categories.reduce((s, c) => s + BigInt(c.amountMinor), 0n).toString(),
      categories,
    };
  }

  /**
   * Attaches a receipt. The bytes decide the type, not the client's word; the same file twice is
   * one document (FR-124), and attaching it to the same purchase again changes nothing.
   */
  async attachReceipt(
    actor: User,
    spaceId: string,
    spendId: string,
    upload: { body: unknown; contentType: string | undefined; filename: string | undefined },
  ): Promise<SpendView> {
    await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    await this.requireSpend(spaceId, spendId);
    if (!Buffer.isBuffer(upload.body) || upload.body.length === 0) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'document_empty', 'Send the file itself as the request body.');
    }
    const bytes = upload.body;
    if (bytes.length > MAX_DOCUMENT_BYTES) {
      throw new AppError(HttpStatus.PAYLOAD_TOO_LARGE, 'too_large', 'A receipt can be up to 5 MB.');
    }
    const type = sniffType(bytes);
    const claimed = upload.contentType?.split(';')[0]?.trim();
    if (!type || type !== claimed) {
      throw new AppError(HttpStatus.UNSUPPORTED_MEDIA_TYPE, 'unsupported_type', 'A receipt is a photo (JPEG, PNG, WebP, HEIC) or a PDF.');
    }
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const filename = cleanFilename(upload.filename, type);

    await this.db.transaction(async (tx) => {
      const [inserted] = await tx
        .insert(documents)
        .values({
          spaceId,
          sha256,
          contentType: type,
          sizeBytes: bytes.length,
          filename,
          content: bytes,
          actorUserId: actor.id,
          createdAt: this.clock.now(),
        })
        .onConflictDoNothing()
        .returning({ id: documents.id });
      const documentId =
        inserted?.id ??
        (
          await tx
            .select({ id: documents.id })
            .from(documents)
            .where(and(eq(documents.spaceId, spaceId), eq(documents.sha256, sha256)))
        )[0]!.id;
      await tx
        .insert(spendAttachments)
        .values({ spendId, documentId, actorUserId: actor.id, attachedAt: this.clock.now() })
        .onConflictDoNothing();
    });
    return (await this.views([spendId]))[0]!;
  }

  /** The stored bytes of a document of the space, for a member who can read the space. */
  async document(userId: string, spaceId: string, documentId: string) {
    await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const [doc] = await this.db
      .select()
      .from(documents)
      .where(and(eq(documents.id, documentId), eq(documents.spaceId, spaceId)));
    if (!doc) throw new AppError(HttpStatus.NOT_FOUND, 'document_not_found', 'No document with this id in the space.');
    return doc;
  }

  // ---------------------------------------------------------------------------------------------

  private async requireSpend(spaceId: string, spendId: string): Promise<void> {
    const [row] = await this.db
      .select({ id: spends.id })
      .from(spends)
      .where(and(eq(spends.id, spendId), eq(spends.spaceId, spaceId)));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'spend_not_found', 'No purchase with this id in the space.');
  }

  private async reversedEntries(entryIds: string[]): Promise<Map<string, string>> {
    if (entryIds.length === 0) return new Map();
    const rows = await this.db
      .select({ id: journalEntries.id, reverses: journalEntries.reversesEntryId })
      .from(journalEntries)
      .where(inArray(journalEntries.reversesEntryId, entryIds));
    return new Map(rows.map((r) => [r.reverses!, r.id]));
  }

  private async replayOrConflict(existing: Spend, hash: string): Promise<SpendView> {
    if (existing.requestHash !== hash) {
      throw new AppError(HttpStatus.CONFLICT, 'idempotency_key_reused', 'This idempotency key was already used for a different purchase.');
    }
    return (await this.views([existing.id]))[0]!;
  }

  /** Keeps the order of `ids`. */
  private async views(ids: string[]): Promise<SpendView[]> {
    if (ids.length === 0) return [];
    const [rows, lines, attached, refundRows] = await Promise.all([
      this.db.select().from(spends).where(inArray(spends.id, ids)),
      this.db.select().from(spendLines).where(inArray(spendLines.spendId, ids)).orderBy(asc(spendLines.lineNo)),
      this.db
        .select({
          spendId: spendAttachments.spendId,
          id: documents.id,
          filename: documents.filename,
          contentType: documents.contentType,
          sizeBytes: documents.sizeBytes,
          sha256: documents.sha256,
        })
        .from(spendAttachments)
        .innerJoin(documents, eq(documents.id, spendAttachments.documentId))
        .where(inArray(spendAttachments.spendId, ids))
        .orderBy(asc(spendAttachments.attachedAt)),
      this.db.select().from(refunds).where(inArray(refunds.spendId, ids)).orderBy(asc(refunds.refundedOn), asc(refunds.createdAt)),
    ]);
    const reversed = await this.reversedEntries([...rows.map((r) => r.entryId), ...refundRows.map((r) => r.entryId)]);
    const byId = new Map(rows.map((r) => [r.id, r]));
    return ids.map((id) => {
      const s = byId.get(id)!;
      return {
        id: s.id,
        payee: s.payee,
        spentOn: s.spentOn,
        paymentAccountId: s.paymentAccountId,
        totalMinor: s.totalMinor.toString(),
        note: s.note,
        lines: lines
          .filter((l) => l.spendId === id)
          .map((l) => ({ lineNo: l.lineNo, categoryAccountId: l.categoryAccountId, amountMinor: l.amountMinor.toString() })),
        receipts: attached
          .filter((a) => a.spendId === id)
          .map(({ id: docId, filename, contentType, sizeBytes, sha256 }) => ({ id: docId, filename, contentType, sizeBytes, sha256 })),
        refundedMinor: refundRows
          .filter((r) => r.spendId === id && !reversed.has(r.entryId))
          .reduce((sum, r) => sum + r.totalMinor, 0n)
          .toString(),
        refunds: refundRows
          .filter((r) => r.spendId === id)
          .map((r) => ({
            id: r.id,
            refundedOn: r.refundedOn,
            totalMinor: r.totalMinor.toString(),
            reversalEntryId: reversed.get(r.entryId) ?? null,
          })),
        entryId: s.entryId,
        reversalEntryId: reversed.get(s.entryId) ?? null,
        createdAt: s.createdAt.toISOString(),
      };
    });
  }
}

/**
 * FR-043: the amount each line takes. By amounts, they must sum to the total; by shares, the total
 * is allocated with largest-remainder (INV-14). A line with neither, or a mix, is refused.
 */
export function splitTotal(total: bigint, lines: SpendInput['lines']): bigint[] {
  const byAmount = lines.every((l) => l.amountMinor !== undefined && l.weight === undefined);
  const byWeight = lines.every((l) => l.weight !== undefined && l.amountMinor === undefined);
  if (!byAmount && !byWeight) {
    throw new AppError(
      HttpStatus.BAD_REQUEST,
      'split_mode_mixed',
      'Give every line its amount, or every line its share — not a mix.',
    );
  }
  if (byWeight) return allocate(total, lines.map((l) => BigInt(l.weight!)));
  const parts = lines.map((l) => BigInt(l.amountMinor!));
  const sum = parts.reduce((s, p) => s + p, 0n);
  if (sum !== total) {
    throw new AppError(HttpStatus.BAD_REQUEST, 'split_mismatch', 'The parts do not sum to the total.', {
      totalMinor: total.toString(),
      linesMinor: sum.toString(),
    });
  }
  return parts;
}

const EXTENSION: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'application/pdf': 'pdf',
};

/** A display name only: path parts and control characters gone, length capped, a fallback if empty. */
function cleanFilename(raw: string | undefined, type: string): string {
  let name = '';
  try {
    name = decodeURIComponent(raw ?? '');
  } catch {
    name = raw ?? '';
  }
  name = name.split(/[\\/]/).pop()!.replace(/[\u0000-\u001f\u007f"]/g, '').trim().slice(0, 120);
  return name || `recibo.${EXTENSION[type]}`;
}
