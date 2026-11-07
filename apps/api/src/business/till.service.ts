import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { Privacy } from '../db/privacy';
import { accounts, CashCountReason, cashCounts } from '../db/schema';
import { SpacesService } from '../spaces/spaces.service';

export type TillStatus = 'not_counted' | 'balanced' | 'short' | 'over';

export interface TillCountView {
  id: string;
  date: string;
  createdAt: string;
  expectedMinor: string;
  countedMinor: string;
  varianceMinor: string;
  reason: CashCountReason | null;
  note: string | null;
  denominations: Record<string, number> | null;
}

export interface TillDayView {
  accountId: string;
  date: string;
  /** What the till held when the day began, by the books. */
  openingMinor: string;
  cashSalesMinor: string;
  otherInMinor: string;
  /** Money that left the till: paid out, banked, moved to petty cash. Negative or zero. */
  outMinor: string;
  /** Count differences already posted that day, with their reasons. */
  differencesMinor: string;
  /** What the till should hold at the end of the day. */
  expectedMinor: string;
  /** The latest count of the day decides: a shortfall is seen the day it happens. */
  status: TillStatus;
  counts: TillCountView[];
  /** The last two weeks of counts, so a run of small shortfalls is not missed. */
  recent: TillCountView[];
}

const view = (c: typeof cashCounts.$inferSelect): TillCountView => ({
  id: c.id,
  date: c.countDate,
  createdAt: c.createdAt.toISOString(),
  expectedMinor: c.expectedMinor.toString(),
  countedMinor: c.countedMinor.toString(),
  varianceMinor: c.varianceMinor.toString(),
  reason: c.reason,
  note: c.note,
  denominations: c.denominations,
});

/**
 * US-051: the till's day — what came in from cash sales and anything else, what went out, what the
 * books expect, and whether the count agreed. The count itself is the cash count (US-015): a
 * difference posts only with a reason, and shows here the same day.
 */
@Injectable()
export class TillService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly privacy: Privacy,
  ) {}

  async day(userId: string, spaceId: string, input: { date?: string; accountId?: string }): Promise<TillDayView> {
    const space = await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    if (space.kind !== 'business') throw new AppError(HttpStatus.CONFLICT, 'business_only', 'The till belongs to a business.');
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(this.clock.now());
    const date = input.date ?? today;
    if (date > today) throw new AppError(HttpStatus.BAD_REQUEST, 'date_in_future', 'A till day is today or before.');

    const [account] = await this.db
      .select()
      .from(accounts)
      .where(and(eq(accounts.spaceId, spaceId), input.accountId ? eq(accounts.id, input.accountId) : eq(accounts.templateKey, 'cash_register')));
    if (!account) {
      if (input.accountId) return this.privacy.accountNotFound(userId, spaceId, input.accountId, 'read', HttpStatus.BAD_REQUEST);
      throw new AppError(HttpStatus.CONFLICT, 'till_missing', 'This business has no cash register account.');
    }
    if (account.moneyKind !== 'cash') throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_cash', 'Only a cash account is counted as a till.');

    // One pass over the account's lines up to the day: before it is the opening; on it, sorted by what the entry was.
    const [row] = await this.db.execute(sql`
      select
        coalesce(sum(case when e.entry_date < ${date} then x.net end), 0)::text as opening,
        coalesce(sum(case when e.entry_date = ${date} and x.kind = 'sale' then x.net end), 0)::text as sales,
        coalesce(sum(case when e.entry_date = ${date} and x.kind = 'difference' then x.net end), 0)::text as differences,
        coalesce(sum(case when e.entry_date = ${date} and x.kind = 'other' and x.net > 0 then x.net end), 0)::text as other_in,
        coalesce(sum(case when e.entry_date = ${date} and x.kind = 'other' and x.net < 0 then x.net end), 0)::text as other_out
      from (
        select l.entry_id,
               sum(case when l.direction = 'debit' then l.amount_minor else -l.amount_minor end) as net,
               case
                 when exists (select 1 from sales s where s.entry_id = l.entry_id and s.kind = 'cash') then 'sale'
                 when exists (select 1 from cash_counts c where c.entry_id = l.entry_id) then 'difference'
                 else 'other'
               end as kind
          from journal_lines l
         where l.account_id = ${account.id}
         group by l.entry_id
      ) x
      join journal_entries e on e.id = x.entry_id
      where e.entry_date <= ${date}
    `).then((r) => r.rows as { opening: string; sales: string; differences: string; other_in: string; other_out: string }[]);
    const opening = BigInt(row!.opening);
    const sales = BigInt(row!.sales);
    const differences = BigInt(row!.differences);
    const otherIn = BigInt(row!.other_in);
    const out = BigInt(row!.other_out);

    const counts = await this.db
      .select()
      .from(cashCounts)
      .where(and(eq(cashCounts.accountId, account.id), eq(cashCounts.countDate, date)))
      .orderBy(asc(cashCounts.createdAt));
    const recent = await this.db
      .select()
      .from(cashCounts)
      .where(and(eq(cashCounts.accountId, account.id), sql`${cashCounts.countDate} > (${date}::date - 14)`, sql`${cashCounts.countDate} <= ${date}`))
      .orderBy(desc(cashCounts.countDate), desc(cashCounts.createdAt));
    const last = counts.at(-1);
    const status: TillStatus = !last ? 'not_counted' : last.varianceMinor === 0n ? 'balanced' : last.varianceMinor < 0n ? 'short' : 'over';

    return {
      accountId: account.id,
      date,
      openingMinor: opening.toString(),
      cashSalesMinor: sales.toString(),
      otherInMinor: otherIn.toString(),
      outMinor: out.toString(),
      differencesMinor: differences.toString(),
      expectedMinor: (opening + sales + otherIn + out + differences).toString(),
      status,
      counts: counts.map(view),
      recent: recent.map(view),
    };
  }
}
