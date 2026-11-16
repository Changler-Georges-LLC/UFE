import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { Database, DB } from '../db/database';
import { RequestDb } from '../db/request-db';
import { SpacesService } from '../spaces/spaces.service';
import { RolloverService, RolloverView } from './rollover.service';

export interface MonthSummary {
  month: string;
  /** FR-106: available on any day — up to today while the month runs. */
  asOf: string;
  complete: boolean;
  daysElapsed: number;
  daysInMonth: number;
  incomeMinor: string;
  spendingMinor: string;
  /** Income less spending: what the month earned, net. */
  earnedMinor: string;
  /**
   * FR-107: money moved into savings — savings accounts, and accounts opened for a goal — less what
   * was taken back out. It was already yours: setting it aside is not earning it.
   */
  savings: { movedInMinor: string; movedOutMinor: string; netMinor: string };
  /** What is owed, opening to closing: new borrowing and card spending raise it, repayments lower it. */
  debt: { openingMinor: string; closingMinor: string; changeMinor: string; borrowedMinor: string; repaidMinor: string };
  /** US-052: what the month carries into the next. */
  carry: RolloverView['carry'];
  position: RolloverView['position'];
  nextMonth: string;
}

const daysIn = (month: string) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
};

/**
 * US-053 / FR-106, FR-107: a month in one view, on any day of it — income, spending, what was set
 * aside, how debt moved, and what carries forward. Every figure comes from entries; savings moved is
 * kept apart from what was earned.
 */
@Injectable()
export class SummaryService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly spaces: SpacesService,
    private readonly requestDb: RequestDb,
    private readonly rollover: RolloverService,
  ) {}

  async summary(userId: string, spaceId: string, month?: string): Promise<MonthSummary> {
    // The rollover checks the reader and the month, and gives what carries forward.
    const r = await this.rollover.rollover(userId, spaceId, month);
    const space = await this.spaces.requirePermission(userId, spaceId, 'ledger.read');

    return this.requestDb.forSpace(space.kind, async () => {
      const [row] = await this.db.execute(sql`
        with month_lines as (
          select l.account_id, l.direction, l.amount_minor, e.is_transfer
            from journal_lines l
            join journal_entries e on e.id = l.entry_id
           where e.space_id = ${spaceId} and e.entry_date >= ${r.openingOn} and e.entry_date <= ${r.closingOn}
        ),
        savings as (
          select a.id from accounts a
           where a.space_id = ${spaceId}
             and (a.money_kind = 'savings'
                  -- A goal's own account counts; the everyday register or bank a goal tracks does not,
                  -- or paying a supplier from the bank would read as dipping into savings.
                  or (a.template_key is null
                      and exists (select 1 from goals g where g.linked_account_id = a.id and g.status in ('active', 'paused'))))
        )
        select
          coalesce(sum(case when a.type = 'income' then (case when m.direction = 'credit' then m.amount_minor else -m.amount_minor end) end), 0)::text as income,
          coalesce(sum(case when a.type = 'expense' then (case when m.direction = 'debit' then m.amount_minor else -m.amount_minor end) end), 0)::text as spending,
          coalesce(sum(case when m.is_transfer and m.account_id in (select id from savings) and m.direction = 'debit' then m.amount_minor end), 0)::text as saved_in,
          coalesce(sum(case when m.is_transfer and m.account_id in (select id from savings) and m.direction = 'credit' then m.amount_minor end), 0)::text as saved_out,
          coalesce(sum(case when a.type = 'liability' and m.direction = 'credit' then m.amount_minor end), 0)::text as borrowed,
          coalesce(sum(case when a.type = 'liability' and m.direction = 'debit' then m.amount_minor end), 0)::text as repaid
          from month_lines m
          join accounts a on a.id = m.account_id
      `).then((x) => x.rows as { income: string; spending: string; saved_in: string; saved_out: string; borrowed: string; repaid: string }[]);

      const income = BigInt(row!.income);
      const spending = BigInt(row!.spending);
      const savedIn = BigInt(row!.saved_in);
      const savedOut = BigInt(row!.saved_out);
      const owed = (key: 'openingMinor' | 'closingMinor') =>
        r.carry.filter((c) => c.group === 'cards' || c.group === 'owed_by_you').reduce((s, c) => s + BigInt(c[key]), 0n);
      const debtOpening = owed('openingMinor');
      const debtClosing = owed('closingMinor');

      return {
        month: r.month,
        asOf: r.closingOn,
        complete: r.complete,
        daysElapsed: Number(r.closingOn.slice(8, 10)),
        daysInMonth: daysIn(r.month),
        incomeMinor: income.toString(),
        spendingMinor: spending.toString(),
        earnedMinor: (income - spending).toString(),
        savings: { movedInMinor: savedIn.toString(), movedOutMinor: savedOut.toString(), netMinor: (savedIn - savedOut).toString() },
        debt: {
          openingMinor: debtOpening.toString(),
          closingMinor: debtClosing.toString(),
          changeMinor: (debtClosing - debtOpening).toString(),
          borrowedMinor: row!.borrowed,
          repaidMinor: row!.repaid,
        },
        carry: r.carry,
        position: r.position,
        nextMonth: r.nextMonth,
      };
    });
  }
}
