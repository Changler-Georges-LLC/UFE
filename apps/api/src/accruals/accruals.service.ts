import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { type AccrualKind, type AccrualState } from '@ufe/shared';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { Account, AccrualItem, accrualItems, accrualReleases, accounts, journalEntries, journalLines, User } from '../db/schema';
import { addMonths, lastDayOf, monthOf } from '../fixed-assets/schedule';
import { dbRefusal, isControlAccount, isUniqueViolation } from '../ledger/ledger.service';
import { SpacesService } from '../spaces/spaces.service';

export interface AccrualInput {
  kind: AccrualKind;
  description: string;
  amountMinor: string;
  counterAccountId: string;
  moneyAccountId?: string;
  recognizedOn: string;
  firstMonth: string;
  months: number;
}

export interface ReceiptInput {
  receivedOn: string;
  actualMinor: string;
  paymentAccountId?: string;
}

export interface AccrualView {
  id: string;
  kind: AccrualKind;
  description: string;
  amountMinor: string;
  counterAccountId: string;
  moneyAccountId: string | null;
  recognizedOn: string;
  openingEntryId: string | null;
  firstMonth: string;
  months: number;
  state: AccrualState;
  /** FR-275: every month, posted or to come; once an accrual's bill is in, the months left are cancelled. */
  schedule: { period: string; amountMinor: string; status: 'posted' | 'planned' | 'cancelled'; entryId: string | null }[];
  releasedMinor: string;
  nextPeriod: string | null;
  /** FR-276: the bill, the linked reversal of what was accrued, and the actual. */
  settlement: {
    settledOn: string;
    actualMinor: string;
    reversedMinor: string;
    reversalEntryId: string | null;
    actualEntryId: string | null;
    paymentAccountId: string | null;
  } | null;
  /** AC-27.6: actual less estimate — kept in view, never folded quietly into the expense. */
  difference: { minor: string; note: string | null; notedAt: string | null } | null;
}

export interface AccrualsView {
  items: AccrualView[];
  /** Differences no one has explained yet. */
  unexplained: number;
}

export interface ReleaseResult {
  through: string;
  posted: { itemId: string; period: string; amountMinor: string; entryId: string }[];
  totalMinor: string;
  refused: { itemId: string; period: string; code: string }[];
}

/** Expenses and income the product posts on its own: never the other side of an accrual. */
const SYSTEM_KEYS: ReadonlySet<string> = new Set([
  'cost_of_sales',
  'sales_discounts',
  'bad_debts',
  'inventory_shrinkage',
  'cash_over_short',
  'depreciation_expense',
  'impairment_loss',
  'disposal_loss',
  'disposal_gain',
  'fx_differences',
  'inventory_method_effect',
]);

/** Each kind's own balance-sheet account. */
const HOLDING: Record<AccrualKind, string> = { accrual: 'accrued_liabilities', prepayment: 'prepaid_expenses', deferred_income: 'deferred_income' };

const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const sum = (xs: bigint[]) => xs.reduce((a, b) => a + b, 0n);

/** FR-275: the amount over its months — equal shares, the centavos left over in the last, summing exactly. */
export function releaseSchedule(amountMinor: bigint, firstMonth: string, months: number): { period: string; amountMinor: bigint }[] {
  const share = amountMinor / BigInt(months);
  const rest = amountMinor - share * BigInt(months);
  return Array.from({ length: months }, (_, i) => ({ period: addMonths(firstMonth, i), amountMinor: i === months - 1 ? share + rest : share })).filter((r) => r.amountMinor > 0n);
}

/**
 * E27 / US-119 / FR-275, FR-276: accruals, prepayments and deferred income, each released over its months
 * by a schedule that sums exactly; an accrual's bill reverses what was accrued, automatically and linked,
 * and the difference between estimate and actual is kept in view until someone explains it (AC-27.6).
 */
@Injectable()
export class AccrualsService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
  ) {}

  async list(userId: string, spaceId: string): Promise<AccrualsView> {
    await this.business(userId, spaceId, 'ledger.read');
    const rows = await this.db.select().from(accrualItems).where(eq(accrualItems.spaceId, spaceId)).orderBy(asc(accrualItems.recognizedOn), asc(accrualItems.createdAt));
    const items = await this.views(rows);
    return { items, unexplained: items.filter((i) => i.difference && !i.difference.note).length };
  }

  async create(actor: User, spaceId: string, idempotencyKey: string, input: AccrualInput): Promise<AccrualView> {
    const space = await this.business(actor.id, spaceId, 'ledger.post');
    const requestHash = hash(['accrual', input]);
    const [replay] = await this.db
      .select()
      .from(accrualItems)
      .where(and(eq(accrualItems.spaceId, spaceId), eq(accrualItems.idempotencyKey, idempotencyKey)));
    if (replay) {
      if (replay.requestHash !== requestHash) throw new AppError(HttpStatus.CONFLICT, 'idempotency_key_reused', 'This idempotency key was already used for a different item.');
      return (await this.views([replay]))[0]!;
    }
    if (input.recognizedOn > this.today(space.timezone)) throw new AppError(HttpStatus.BAD_REQUEST, 'date_in_future', 'An item is recorded today or before.');
    const chart = await this.chart(spaceId);
    const counter = chart.find((a) => a.id === input.counterAccountId);
    const wanted = input.kind === 'deferred_income' ? 'income' : 'expense';
    if (!counter || counter.type !== wanted || counter.isGroup || counter.archivedAt || isControlAccount(counter) || SYSTEM_KEYS.has(counter.templateKey ?? '')) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'counter_account_invalid', wanted === 'income' ? 'Choose the income it will be.' : 'Choose the expense it is.', { expected: wanted });
    }
    const cash = input.kind !== 'accrual';
    let money: Account | undefined;
    if (cash) {
      money = chart.find((a) => a.id === input.moneyAccountId);
      if (!money || !money.moneyKind || money.isGroup || money.archivedAt) {
        throw new AppError(HttpStatus.BAD_REQUEST, 'money_account_invalid', 'Choose the money account it was paid from or received into.');
      }
      if (input.firstMonth < monthOf(input.recognizedOn)) {
        throw new AppError(HttpStatus.BAD_REQUEST, 'first_month_before_payment', 'A prepayment or deferral is released from the month the money moved, or later.');
      }
    } else if (input.moneyAccountId) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'money_account_invalid', 'An accrual moves no money until its bill comes.');
    }
    const amount = BigInt(input.amountMinor);
    if (amount < BigInt(input.months)) throw new AppError(HttpStatus.BAD_REQUEST, 'amount_too_small', 'The amount is too small to spread over that many months.');
    const holding = this.account(chart, HOLDING[input.kind]);
    try {
      const id = await this.db.transaction(async (tx) => {
        const now = this.clock.now();
        let openingEntryId: string | null = null;
        if (cash) {
          const [entry] = await tx
            .insert(journalEntries)
            .values({
              spaceId,
              entryDate: input.recognizedOn,
              description: `${input.kind === 'prepayment' ? 'Pago por adelantado' : 'Cobro por adelantado'}: ${input.description.trim()}`,
              currency: space.functionalCurrency,
              source: 'system',
              idempotencyKey: `${idempotencyKey}:accrual-opening`,
              requestHash,
              actorUserId: actor.id,
              createdAt: now,
            })
            .returning({ id: journalEntries.id });
          const prepay = input.kind === 'prepayment';
          await tx.insert(journalLines).values([
            { entryId: entry!.id, lineNo: 1, accountId: prepay ? holding.id : money!.id, direction: 'debit', amountMinor: amount },
            { entryId: entry!.id, lineNo: 2, accountId: prepay ? money!.id : holding.id, direction: 'credit', amountMinor: amount },
          ]);
          openingEntryId = entry!.id;
        }
        const [item] = await tx
          .insert(accrualItems)
          .values({
            spaceId,
            kind: input.kind,
            description: input.description.trim(),
            amountMinor: amount,
            counterAccountId: counter.id,
            moneyAccountId: money?.id ?? null,
            recognizedOn: input.recognizedOn,
            openingEntryId,
            firstMonth: input.firstMonth,
            months: input.months,
            actorUserId: actor.id,
            idempotencyKey,
            requestHash,
            createdAt: now,
          })
          .returning();
        return item!.id;
      });
      return (await this.views([await this.find(spaceId, id)]))[0]!;
    } catch (err) {
      if (err instanceof AppError) throw err;
      if (isUniqueViolation(err)) return this.create(actor, spaceId, idempotencyKey, input);
      throw dbRefusal(err) ?? err;
    }
  }

  /** FR-275: posts every month not yet posted, through a month that has ended. Safe to run again. */
  async release(actor: User, spaceId: string, through: string): Promise<ReleaseResult> {
    const space = await this.business(actor.id, spaceId, 'ledger.post');
    if (through >= monthOf(this.today(space.timezone))) throw new AppError(HttpStatus.BAD_REQUEST, 'month_not_over', 'Releases are posted for months that have ended.');
    const chart = await this.chart(spaceId);
    const items = await this.db.select().from(accrualItems).where(eq(accrualItems.spaceId, spaceId)).orderBy(asc(accrualItems.recognizedOn), asc(accrualItems.createdAt));
    const views = await this.views(items);
    const result: ReleaseResult = { through, posted: [], totalMinor: '0', refused: [] };
    for (const [i, view] of views.entries()) {
      const item = items[i]!;
      const holding = this.account(chart, HOLDING[item.kind]);
      for (const row of view.schedule.filter((r) => r.status === 'planned' && r.period <= through)) {
        try {
          const entryId = await this.db.transaction(async (tx) => {
            // An accrual whose bill came in meanwhile releases nothing more.
            const [locked] = await tx.select().from(accrualItems).where(eq(accrualItems.id, item.id)).for('update');
            if (locked!.settledOn) return null;
            const now = this.clock.now();
            const amount = BigInt(row.amountMinor);
            const [entry] = await tx
              .insert(journalEntries)
              .values({
                spaceId,
                entryDate: lastDayOf(row.period),
                description: `${item.kind === 'deferred_income' ? 'Ingreso devengado' : 'Gasto devengado'} ${row.period}: ${item.description}`,
                currency: space.functionalCurrency,
                source: 'system',
                idempotencyKey: `accrual-release:${item.id}:${row.period}`,
                requestHash: hash(['accrual-release', item.id, row.period, row.amountMinor]),
                actorUserId: actor.id,
                createdAt: now,
              })
              .returning({ id: journalEntries.id });
            // An accrual and a prepayment are expensed; deferred income is earned.
            const income = item.kind === 'deferred_income';
            await tx.insert(journalLines).values([
              { entryId: entry!.id, lineNo: 1, accountId: income ? holding.id : item.counterAccountId, direction: 'debit', amountMinor: amount },
              { entryId: entry!.id, lineNo: 2, accountId: income ? item.counterAccountId : holding.id, direction: 'credit', amountMinor: amount },
            ]);
            await tx.insert(accrualReleases).values({ spaceId, itemId: item.id, period: row.period, amountMinor: amount, entryId: entry!.id, actorUserId: actor.id, createdAt: now });
            return entry!.id;
          });
          if (entryId) result.posted.push({ itemId: item.id, period: row.period, amountMinor: row.amountMinor, entryId });
          else break;
        } catch (err) {
          if (isUniqueViolation(err)) continue;
          const refusal = dbRefusal(err);
          if (!refusal) throw err;
          result.refused.push({ itemId: item.id, period: row.period, code: (refusal.getResponse() as { error: { code: string } }).error.code });
          break;
        }
      }
    }
    result.totalMinor = sum(result.posted.map((p) => BigInt(p.amountMinor))).toString();
    return result;
  }

  /**
   * FR-276, AC-27.6: an accrual's bill came in. What was accrued is reversed — automatically, in an entry
   * linked to this item — the actual is posted, the months not yet posted are cancelled, and the difference
   * between estimate and actual is recorded and shown, not absorbed. An actual of zero: the bill never came.
   */
  async receipt(actor: User, spaceId: string, itemId: string, input: ReceiptInput): Promise<AccrualView> {
    const space = await this.business(actor.id, spaceId, 'ledger.post');
    const item = await this.find(spaceId, itemId);
    if (item.kind !== 'accrual') throw new AppError(HttpStatus.CONFLICT, 'not_an_accrual', 'Only an accrual waits for a bill.');
    if (item.settledOn) throw settled();
    if (input.receivedOn > this.today(space.timezone)) throw new AppError(HttpStatus.BAD_REQUEST, 'date_in_future', 'A bill is recorded today or before.');
    if (input.receivedOn < item.recognizedOn) throw new AppError(HttpStatus.BAD_REQUEST, 'before_recognition', 'The bill cannot come before the accrual was recorded.');
    const actual = BigInt(input.actualMinor);
    const chart = await this.chart(spaceId);
    let payment: Account | undefined;
    if (actual > 0n) {
      payment = chart.find((a) => a.id === input.paymentAccountId);
      if (!payment || !payment.moneyKind || payment.isGroup || payment.archivedAt) {
        throw new AppError(HttpStatus.BAD_REQUEST, 'payment_account_invalid', 'Choose the money account the bill was paid from.');
      }
    }
    const holding = this.account(chart, HOLDING.accrual);
    try {
      await this.db.transaction(async (tx) => {
        const [locked] = await tx.select().from(accrualItems).where(eq(accrualItems.id, item.id)).for('update');
        if (locked!.settledOn) throw settled();
        const released = sum((await tx.select({ a: accrualReleases.amountMinor }).from(accrualReleases).where(eq(accrualReleases.itemId, item.id))).map((r) => r.a));
        const now = this.clock.now();
        const entry = async (suffix: string, description: string, lines: { accountId: string; direction: 'debit' | 'credit'; amountMinor: bigint }[]) => {
          const [e] = await tx
            .insert(journalEntries)
            .values({
              spaceId,
              entryDate: input.receivedOn,
              description,
              currency: space.functionalCurrency,
              source: 'system',
              idempotencyKey: `accrual-${suffix}:${item.id}`,
              requestHash: hash(['accrual', suffix, item.id, input]),
              actorUserId: actor.id,
              createdAt: now,
            })
            .returning({ id: journalEntries.id });
          await tx.insert(journalLines).values(lines.map((l, i) => ({ entryId: e!.id, lineNo: i + 1, ...l })));
          return e!.id;
        };
        const reversalEntryId =
          released > 0n
            ? await entry('reversal', `Reversión del devengo: ${item.description}`, [
                { accountId: holding.id, direction: 'debit', amountMinor: released },
                { accountId: item.counterAccountId, direction: 'credit', amountMinor: released },
              ])
            : null;
        const actualEntryId =
          actual > 0n
            ? await entry('actual', `Factura real: ${item.description}`, [
                { accountId: item.counterAccountId, direction: 'debit', amountMinor: actual },
                { accountId: payment!.id, direction: 'credit', amountMinor: actual },
              ])
            : null;
        await tx
          .update(accrualItems)
          .set({ settledOn: input.receivedOn, actualMinor: actual, differenceMinor: actual - item.amountMinor, paymentAccountId: payment?.id ?? null, reversalEntryId, actualEntryId })
          .where(eq(accrualItems.id, item.id));
      });
    } catch (err) {
      if (err instanceof AppError) throw err;
      if (isUniqueViolation(err) || code(err) === 'UF018') throw settled();
      throw dbRefusal(err) ?? err;
    }
    return (await this.views([await this.find(spaceId, itemId)]))[0]!;
  }

  /** AC-27.6: the difference explained in someone's words — it stays on the record, explained. */
  async explain(actor: User, spaceId: string, itemId: string, note: string): Promise<AccrualView> {
    await this.business(actor.id, spaceId, 'ledger.post');
    const item = await this.find(spaceId, itemId);
    if (!item.settledOn || item.differenceMinor === 0n) throw new AppError(HttpStatus.CONFLICT, 'no_difference', 'There is no difference to explain.');
    if (item.differenceNote) throw new AppError(HttpStatus.CONFLICT, 'difference_explained', 'This difference is already explained.');
    try {
      await this.db.update(accrualItems).set({ differenceNote: note.trim(), differenceNotedAt: this.clock.now(), differenceNotedBy: actor.id }).where(eq(accrualItems.id, item.id));
    } catch (err) {
      if (code(err) === 'UF018') throw new AppError(HttpStatus.CONFLICT, 'difference_explained', 'This difference is already explained.');
      throw err;
    }
    return (await this.views([await this.find(spaceId, itemId)]))[0]!;
  }

  private async views(rows: AccrualItem[]): Promise<AccrualView[]> {
    if (rows.length === 0) return [];
    const releases = await this.db
      .select()
      .from(accrualReleases)
      .where(
        inArray(
          accrualReleases.itemId,
          rows.map((r) => r.id),
        ),
      )
      .orderBy(asc(accrualReleases.period));
    return rows.map((item) => {
      const mine = new Map(releases.filter((r) => r.itemId === item.id).map((r) => [r.period, r]));
      const schedule = releaseSchedule(item.amountMinor, item.firstMonth, item.months).map((r) => {
        const done = mine.get(r.period);
        return {
          period: r.period,
          amountMinor: (done?.amountMinor ?? r.amountMinor).toString(),
          status: done ? ('posted' as const) : item.settledOn ? ('cancelled' as const) : ('planned' as const),
          entryId: done?.entryId ?? null,
        };
      });
      const released = sum([...mine.values()].map((r) => r.amountMinor));
      const planned = schedule.filter((r) => r.status === 'planned');
      const state: AccrualState = item.settledOn || (item.kind !== 'accrual' && planned.length === 0) ? 'settled' : planned.length ? 'releasing' : 'awaiting_receipt';
      return {
        id: item.id,
        kind: item.kind,
        description: item.description,
        amountMinor: item.amountMinor.toString(),
        counterAccountId: item.counterAccountId,
        moneyAccountId: item.moneyAccountId,
        recognizedOn: item.recognizedOn,
        openingEntryId: item.openingEntryId,
        firstMonth: item.firstMonth,
        months: item.months,
        state,
        schedule,
        releasedMinor: released.toString(),
        nextPeriod: planned[0]?.period ?? null,
        settlement: item.settledOn
          ? {
              settledOn: item.settledOn,
              actualMinor: item.actualMinor!.toString(),
              reversedMinor: released.toString(),
              reversalEntryId: item.reversalEntryId,
              actualEntryId: item.actualEntryId,
              paymentAccountId: item.paymentAccountId,
            }
          : null,
        difference:
          item.settledOn && item.differenceMinor !== 0n
            ? { minor: item.differenceMinor!.toString(), note: item.differenceNote, notedAt: item.differenceNotedAt?.toISOString() ?? null }
            : null,
      };
    });
  }

  private async find(spaceId: string, itemId: string): Promise<AccrualItem> {
    const [row] = await this.db
      .select()
      .from(accrualItems)
      .where(and(eq(accrualItems.id, itemId), eq(accrualItems.spaceId, spaceId)));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'accrual_not_found', 'No such item in this space.');
    return row;
  }

  private chart(spaceId: string): Promise<Account[]> {
    return this.db.select().from(accounts).where(eq(accounts.spaceId, spaceId));
  }

  private account(chart: Account[], key: string): Account {
    const found = chart.find((a) => a.templateKey === key);
    if (!found) throw new AppError(HttpStatus.CONFLICT, 'accrual_accounts_missing', 'This business has no accrual accounts.', { key });
    return found;
  }

  private async business(userId: string, spaceId: string, action: 'ledger.post' | 'ledger.read') {
    const space = await this.spaces.requirePermission(userId, spaceId, action);
    if (space.kind !== 'business') throw new AppError(HttpStatus.CONFLICT, 'business_only', 'Accruals belong to a business.');
    return space;
  }

  private today(timezone: string): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(this.clock.now());
  }
}

const settled = () => new AppError(HttpStatus.CONFLICT, 'accrual_settled', 'This accrual’s bill is already recorded.');
const code = (err: unknown) => (err as { code?: string }).code ?? (err as { cause?: { code?: string } }).cause?.code;
