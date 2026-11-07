import { createHash } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, sql } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { accounts, CashCount, CashCountReason, cashCounts, journalEntries, journalLines, User } from '../db/schema';
import { SpacesService } from '../spaces/spaces.service';
import { Privacy } from '../db/privacy';
import { denominationTotal } from '@ufe/shared';

export interface CashCountInput {
  accountId: string;
  countedMinor: string;
  reason?: CashCountReason;
  note?: string;
  date?: string;
  /** US-051: the count by bill and coin; it must add up to countedMinor. */
  denominations?: Record<string, number>;
}

export interface CashCountView {
  id: string;
  accountId: string;
  date: string;
  expectedMinor: string;
  countedMinor: string;
  /** Counted minus expected: negative when cash is short, positive when there is more than expected. */
  varianceMinor: string;
  reason: CashCountReason | null;
  note: string | null;
  denominations: Record<string, number> | null;
  entryId: string | null;
  createdAt: string;
}

const toView = (c: CashCount): CashCountView => ({
  id: c.id,
  accountId: c.accountId,
  date: c.countDate,
  expectedMinor: c.expectedMinor.toString(),
  countedMinor: c.countedMinor.toString(),
  varianceMinor: c.varianceMinor.toString(),
  reason: c.reason,
  note: c.note,
  denominations: c.denominations,
  entryId: c.entryId,
  createdAt: c.createdAt.toISOString(),
});

function countHash(input: CashCountInput): string {
  return createHash('sha256')
    .update(
      JSON.stringify(['cash-count', input.accountId, input.countedMinor, input.reason ?? null, input.note ?? null, input.date ?? null, input.denominations ?? null]),
    )
    .digest('hex');
}

/**
 * US-015 / FR-030. You say what you counted; the ledger says what was expected. Any difference is
 * posted as its own entry with a mandatory reason (RCP-18 short, RCP-19 over), never absorbed, and
 * the cash account then equals what was counted (AC-03.4).
 */
@Injectable()
export class CashCountService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly privacy: Privacy,
  ) {}

  async record(actor: User, spaceId: string, idempotencyKey: string, input: CashCountInput): Promise<CashCountView> {
    const space = await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    const hash = countHash(input);

    const [replay] = await this.db
      .select()
      .from(cashCounts)
      .where(and(eq(cashCounts.spaceId, spaceId), eq(cashCounts.idempotencyKey, idempotencyKey)));
    if (replay) {
      if (replay.requestHash !== hash) {
        throw new AppError(HttpStatus.CONFLICT, 'idempotency_key_reused', 'This idempotency key was already used for a different count.');
      }
      return toView(replay);
    }

    const date = input.date ?? new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(this.clock.now());
    const counted = BigInt(input.countedMinor);
    // Zero counts say nothing, so only the bills and coins actually found are kept.
    const denominations = input.denominations ? Object.fromEntries(Object.entries(input.denominations).filter(([, n]) => n > 0)) : null;
    if (input.denominations) {
      const total = denominationTotal(space.functionalCurrency, input.denominations);
      if (total === null) {
        throw new AppError(HttpStatus.BAD_REQUEST, 'denominations_unknown', 'Count in the bills and coins of the space currency.');
      }
      if (total !== counted) {
        throw new AppError(HttpStatus.BAD_REQUEST, 'denominations_mismatch', 'The bills and coins do not add up to the amount counted.', {
          totalMinor: total.toString(),
        });
      }
    }

    const [readable] = await this.db
      .select({ id: accounts.id })
      .from(accounts)
      .where(and(eq(accounts.id, input.accountId), eq(accounts.spaceId, spaceId)));
    if (!readable) await this.privacy.accountNotFound(actor.id, spaceId, input.accountId, 'count');

    const saved = await this.db.transaction(async (tx) => {
      // Locking the account serialises counts of the same cash, so two can never both "fix" it.
      const [account] = await tx
        .select()
        .from(accounts)
        .where(and(eq(accounts.id, input.accountId), eq(accounts.spaceId, spaceId)))
        .for('update');
      if (!account) throw new AppError(HttpStatus.NOT_FOUND, 'account_not_found', 'No account with this id in the space.');
      if (account.moneyKind !== 'cash') {
        throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_cash', 'Only a cash account can be counted.');
      }
      if (account.archivedAt) {
        throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_postable', 'This account is archived.');
      }

      const [row] = await tx.execute(sql`
        select coalesce(sum(case when direction = 'debit' then amount_minor else -amount_minor end), 0)::text as net
          from journal_lines where account_id = ${account.id}
      `).then((r) => r.rows as { net: string }[]);
      const expected = BigInt(row!.net);
      const variance = counted - expected;

      if (variance !== 0n && !input.reason) {
        throw new AppError(HttpStatus.BAD_REQUEST, 'reason_required', 'A difference needs a reason.', {
          expectedMinor: expected.toString(),
          varianceMinor: variance.toString(),
        });
      }

      let entryId: string | null = null;
      if (variance !== 0n) {
        const [overShort] = await tx
          .select({ id: accounts.id })
          .from(accounts)
          .where(and(eq(accounts.spaceId, spaceId), eq(accounts.templateKey, 'cash_over_short')));
        if (!overShort) throw new Error(`space ${spaceId} has no cash over/short account`);
        const amount = variance < 0n ? -variance : variance;
        const [entry] = await tx
          .insert(journalEntries)
          .values({
            spaceId,
            entryDate: date,
            description: 'Diferencia en conteo de efectivo',
            currency: space.functionalCurrency,
            source: 'manual',
            idempotencyKey: `${idempotencyKey}:variance`,
            requestHash: hash,
            actorUserId: actor.id,
            createdAt: this.clock.now(),
          })
          .returning({ id: journalEntries.id });
        // RCP-18 (short): Dr cash over/short · Cr cash. RCP-19 (over): Dr cash · Cr cash over/short.
        const short = variance < 0n;
        await tx.insert(journalLines).values([
          { entryId: entry!.id, lineNo: 1, accountId: short ? overShort.id : account.id, direction: 'debit', amountMinor: amount },
          { entryId: entry!.id, lineNo: 2, accountId: short ? account.id : overShort.id, direction: 'credit', amountMinor: amount },
        ]);
        entryId = entry!.id;
      }

      const [count] = await tx
        .insert(cashCounts)
        .values({
          spaceId,
          accountId: account.id,
          countDate: date,
          expectedMinor: expected,
          countedMinor: counted,
          varianceMinor: variance,
          // A matching count needs no reason, so none is kept.
          reason: variance === 0n ? null : (input.reason ?? null),
          note: input.note ?? null,
          denominations,
          entryId,
          actorUserId: actor.id,
          idempotencyKey,
          requestHash: hash,
          createdAt: this.clock.now(),
        })
        .returning();
      return count!;
    });
    return toView(saved);
  }

  async list(userId: string, spaceId: string, accountId: string): Promise<CashCountView[]> {
    await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const rows = await this.db
      .select()
      .from(cashCounts)
      .where(and(eq(cashCounts.spaceId, spaceId), eq(cashCounts.accountId, accountId)))
      .orderBy(desc(cashCounts.createdAt))
      .limit(50);
    return rows.map(toView);
  }
}
