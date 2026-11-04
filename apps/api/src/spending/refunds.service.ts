import { createHash } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { allocate } from '../common/allocate';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { accounts, journalEntries, journalLines, Refund, refundLines, refunds, spendLines, spends, User } from '../db/schema';
import { dbRefusal, isUniqueViolation } from '../ledger/ledger.service';
import { SpacesService } from '../spaces/spaces.service';

export interface RefundInput {
  /** The purchase it gives money back for, when it was recorded. */
  spendId?: string;
  refundedOn: string;
  /** Defaults to the account the purchase was paid from. */
  depositAccountId?: string;
  totalMinor: string;
  /** Which categories get it back. Omitted with a purchase: spread over what is left of each, in proportion. */
  lines?: { categoryAccountId: string; amountMinor: string }[];
  payee?: string;
  note?: string;
}

export interface RefundView {
  id: string;
  spendId: string | null;
  payee: string | null;
  refundedOn: string;
  depositAccountId: string;
  totalMinor: string;
  note: string | null;
  lines: { lineNo: number; categoryAccountId: string; amountMinor: string }[];
  entryId: string;
  reversalEntryId: string | null;
  createdAt: string;
}

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

function refundHash(input: RefundInput): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        'refund',
        input.spendId ?? null,
        input.refundedOn,
        input.depositAccountId ?? null,
        input.totalMinor,
        input.lines?.map((l) => [l.categoryAccountId, l.amountMinor]) ?? null,
        input.payee ?? null,
        input.note ?? null,
      ]),
    )
    .digest('hex');
}

/** Entry ids that have been reversed — a reversed refund or purchase counts for nothing. */
export async function reversedEntryIds(db: Database | Tx, entryIds: string[]): Promise<Map<string, string>> {
  if (entryIds.length === 0) return new Map();
  const rows = await db
    .select({ id: journalEntries.id, reverses: journalEntries.reversesEntryId })
    .from(journalEntries)
    .where(inArray(journalEntries.reversesEntryId, entryIds));
  return new Map(rows.map((r) => [r.reverses!, r.id]));
}

/**
 * US-021 / FR-044. A refund reduces the categories the money was spent on — it is a contra to the
 * expense, never income (AC-04.4: a RD$500 refund of a RD$1,500 purchase leaves the category at
 * RD$1,000 and income untouched). Linked to its purchase, it can never give back more than was
 * spent in a category.
 */
@Injectable()
export class RefundsService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
  ) {}

  async record(actor: User, spaceId: string, idempotencyKey: string, input: RefundInput): Promise<RefundView> {
    const space = await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    const hash = refundHash(input);
    const [replay] = await this.db
      .select()
      .from(refunds)
      .where(and(eq(refunds.spaceId, spaceId), eq(refunds.idempotencyKey, idempotencyKey)));
    if (replay) return this.replayOrConflict(replay, hash);

    const total = BigInt(input.totalMinor);
    const chart = await this.db.select().from(accounts).where(eq(accounts.spaceId, spaceId));
    const byId = new Map(chart.map((a) => [a.id, a]));

    try {
      const id = await this.db.transaction(async (tx) => {
        let payee = input.payee ?? null;
        let depositId = input.depositAccountId;
        let lines: { categoryAccountId: string; amount: bigint }[];

        if (input.spendId) {
          // Locking the purchase serialises its refunds, so two can never both take the last of it.
          const [spend] = await tx
            .select()
            .from(spends)
            .where(and(eq(spends.id, input.spendId), eq(spends.spaceId, spaceId)))
            .for('update');
          if (!spend) throw new AppError(HttpStatus.NOT_FOUND, 'spend_not_found', 'No purchase with this id in the space.');
          if ((await reversedEntryIds(tx, [spend.entryId])).size > 0) {
            throw new AppError(HttpStatus.BAD_REQUEST, 'spend_reversed', 'This purchase was cancelled; there is nothing to refund.');
          }
          payee ??= spend.payee;
          depositId ??= spend.paymentAccountId;
          const remaining = await this.remaining(tx, spend.id);
          const left = [...remaining.values()].reduce((s, v) => s + v, 0n);
          if (input.lines) {
            lines = input.lines.map((l) => ({ categoryAccountId: l.categoryAccountId, amount: BigInt(l.amountMinor) }));
            for (const l of lines) {
              const room = remaining.get(l.categoryAccountId);
              if (room === undefined) {
                throw new AppError(HttpStatus.BAD_REQUEST, 'category_not_in_purchase', 'That category was not part of this purchase.', {
                  accountId: l.categoryAccountId,
                });
              }
              if (l.amount > room) {
                throw new AppError(HttpStatus.BAD_REQUEST, 'refund_exceeds_original', 'More than was spent there cannot come back.', {
                  accountId: l.categoryAccountId,
                  refundableMinor: room.toString(),
                });
              }
            }
          } else {
            if (total > left) {
              throw new AppError(HttpStatus.BAD_REQUEST, 'refund_exceeds_original', 'More than was spent cannot come back.', {
                refundableMinor: left.toString(),
              });
            }
            // Spread over what each category still has, so no line can pass its own limit (INV-14).
            const open = [...remaining.entries()].filter(([, v]) => v > 0n);
            const parts = allocate(
              total,
              open.map(([, v]) => v),
            );
            lines = open.map(([categoryAccountId], i) => ({ categoryAccountId, amount: parts[i]! })).filter((l) => l.amount > 0n);
          }
        } else {
          if (!input.lines) {
            throw new AppError(HttpStatus.BAD_REQUEST, 'refund_lines_required', 'Without its purchase, say which category the money returns to.');
          }
          if (!depositId) {
            throw new AppError(HttpStatus.BAD_REQUEST, 'deposit_required', 'Without its purchase, say where the money came back.');
          }
          lines = input.lines.map((l) => ({ categoryAccountId: l.categoryAccountId, amount: BigInt(l.amountMinor) }));
        }

        const sum = lines.reduce((s, l) => s + l.amount, 0n);
        if (sum !== total) {
          throw new AppError(HttpStatus.BAD_REQUEST, 'split_mismatch', 'The parts do not sum to the refund.', {
            totalMinor: total.toString(),
            linesMinor: sum.toString(),
          });
        }
        if (new Set(lines.map((l) => l.categoryAccountId)).size !== lines.length) {
          throw new AppError(HttpStatus.BAD_REQUEST, 'duplicate_category', 'Each category appears once in a refund.');
        }
        const deposit = byId.get(depositId);
        if (!deposit) throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_found', 'Unknown account for this space.');
        if (!deposit.moneyKind) {
          throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_money', 'Money comes back to cash, a bank or a card.');
        }
        for (const l of lines) {
          const category = byId.get(l.categoryAccountId);
          if (!category) throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_found', 'Unknown account for this space.');
          // FR-044: never income — a refund only ever reduces an expense.
          if (category.type !== 'expense') {
            throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_expense', 'A refund goes back to the expense it came from.', {
              accountId: category.id,
            });
          }
        }
        for (const a of [deposit, ...lines.map((l) => byId.get(l.categoryAccountId)!)]) {
          if (a.isGroup || a.archivedAt) {
            throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_postable', 'This account cannot receive entries.', {
              accountId: a.id,
            });
          }
        }

        const [entry] = await tx
          .insert(journalEntries)
          .values({
            spaceId,
            entryDate: input.refundedOn,
            description: payee ? `Devolución · ${payee}` : 'Devolución',
            currency: space.functionalCurrency,
            source: 'manual',
            idempotencyKey: `${idempotencyKey}:refund`,
            requestHash: hash,
            actorUserId: actor.id,
            createdAt: this.clock.now(),
          })
          .returning({ id: journalEntries.id });
        // Dr where the money came back · Cr each category it was spent on.
        await tx.insert(journalLines).values([
          { entryId: entry!.id, lineNo: 1, accountId: deposit.id, direction: 'debit' as const, amountMinor: total },
          ...lines.map((l, i) => ({
            entryId: entry!.id,
            lineNo: i + 2,
            accountId: l.categoryAccountId,
            direction: 'credit' as const,
            amountMinor: l.amount,
          })),
        ]);
        const [refund] = await tx
          .insert(refunds)
          .values({
            spaceId,
            spendId: input.spendId ?? null,
            payee,
            refundedOn: input.refundedOn,
            depositAccountId: deposit.id,
            totalMinor: total,
            note: input.note ?? null,
            entryId: entry!.id,
            actorUserId: actor.id,
            idempotencyKey,
            requestHash: hash,
            createdAt: this.clock.now(),
          })
          .returning({ id: refunds.id });
        await tx.insert(refundLines).values(
          lines.map((l, i) => ({ refundId: refund!.id, lineNo: i + 1, categoryAccountId: l.categoryAccountId, amountMinor: l.amount })),
        );
        return refund!.id;
      });
      return (await this.views([id]))[0]!;
    } catch (err) {
      if (isUniqueViolation(err)) {
        const [winner] = await this.db
          .select()
          .from(refunds)
          .where(and(eq(refunds.spaceId, spaceId), eq(refunds.idempotencyKey, idempotencyKey)));
        if (winner) return this.replayOrConflict(winner, hash);
      }
      throw dbRefusal(err) ?? err;
    }
  }

  async list(userId: string, spaceId: string, limit: number): Promise<RefundView[]> {
    await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const rows = await this.db
      .select({ id: refunds.id })
      .from(refunds)
      .where(eq(refunds.spaceId, spaceId))
      .orderBy(desc(refunds.refundedOn), desc(refunds.createdAt))
      .limit(limit);
    return this.views(rows.map((r) => r.id));
  }

  /** What each category of a purchase can still give back: spent there, less live refunds. */
  private async remaining(tx: Tx, spendId: string): Promise<Map<string, bigint>> {
    const spent = await tx.select().from(spendLines).where(eq(spendLines.spendId, spendId)).orderBy(asc(spendLines.lineNo));
    const earlier = await tx.select().from(refunds).where(eq(refunds.spendId, spendId));
    const reversed = await reversedEntryIds(
      tx,
      earlier.map((r) => r.entryId),
    );
    const live = earlier.filter((r) => !reversed.has(r.entryId)).map((r) => r.id);
    const given = live.length ? await tx.select().from(refundLines).where(inArray(refundLines.refundId, live)) : [];
    const left = new Map(spent.map((l) => [l.categoryAccountId, l.amountMinor]));
    for (const g of given) left.set(g.categoryAccountId, (left.get(g.categoryAccountId) ?? 0n) - g.amountMinor);
    return left;
  }

  private async replayOrConflict(existing: Refund, hash: string): Promise<RefundView> {
    if (existing.requestHash !== hash) {
      throw new AppError(HttpStatus.CONFLICT, 'idempotency_key_reused', 'This idempotency key was already used for a different refund.');
    }
    return (await this.views([existing.id]))[0]!;
  }

  /** Keeps the order of `ids`. */
  private async views(ids: string[]): Promise<RefundView[]> {
    if (ids.length === 0) return [];
    const [rows, lines] = await Promise.all([
      this.db.select().from(refunds).where(inArray(refunds.id, ids)),
      this.db.select().from(refundLines).where(inArray(refundLines.refundId, ids)).orderBy(asc(refundLines.lineNo)),
    ]);
    const reversed = await reversedEntryIds(
      this.db,
      rows.map((r) => r.entryId),
    );
    const byId = new Map(rows.map((r) => [r.id, r]));
    return ids.map((id) => {
      const r = byId.get(id)!;
      return {
        id: r.id,
        spendId: r.spendId,
        payee: r.payee,
        refundedOn: r.refundedOn,
        depositAccountId: r.depositAccountId,
        totalMinor: r.totalMinor.toString(),
        note: r.note,
        lines: lines
          .filter((l) => l.refundId === id)
          .map((l) => ({ lineNo: l.lineNo, categoryAccountId: l.categoryAccountId, amountMinor: l.amountMinor.toString() })),
        entryId: r.entryId,
        reversalEntryId: reversed.get(r.entryId) ?? null,
        createdAt: r.createdAt.toISOString(),
      };
    });
  }
}
