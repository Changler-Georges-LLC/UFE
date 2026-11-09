import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { RequestDb } from '../db/request-db';
import { AccountType, MoneyKind } from '../db/schema';
import { SpacesService } from '../spaces/spaces.service';

/** How an account counts in what is carried forward. Income and spending do not carry: they end in the month's result. */
export type CarryGroup = 'money' | 'owed_to_you' | 'stock' | 'prepaid' | 'fixed_assets' | 'cards' | 'owed_by_you' | 'equity';

export interface RolloverAccount {
  id: string;
  code: string;
  name: string | null;
  templateKey: string | null;
  type: AccountType;
  moneyKind: MoneyKind | null;
  group: CarryGroup;
  /** In the account's natural sign: what you have or are owed is positive, what you owe is positive too. */
  openingMinor: string;
  movementMinor: string;
  closingMinor: string;
}

export interface RolloverView {
  month: string;
  /** The first day of the month: its opening is everything before it (FR-105), never a stored figure. */
  openingOn: string;
  /** The last day counted: the month's end, or today while the month is still running. */
  closingOn: string;
  complete: boolean;
  nextMonth: string;
  accounts: RolloverAccount[];
  /** What is carried into next month, by group, opening → closing. */
  carry: { group: CarryGroup; openingMinor: string; closingMinor: string }[];
  /** Assets less liabilities, at the opening and at the close. */
  position: { openingMinor: string; closingMinor: string };
  /** Income less spending in the month — the part of the change in position that was earned or spent. */
  resultMinor: string;
}

const GROUP_ORDER: CarryGroup[] = ['money', 'owed_to_you', 'stock', 'prepaid', 'fixed_assets', 'cards', 'owed_by_you', 'equity'];

function groupOf(type: AccountType, moneyKind: MoneyKind | null, templateKey: string | null): CarryGroup | null {
  if (type === 'asset') {
    // Cash, bank, savings, debit and prepaid cards, payment wallets: all money you hold.
    if (moneyKind) return 'money';
    if (templateKey === 'inventory') return 'stock';
    // US-119: paid ahead, not yet used — not money anyone owes.
    if (templateKey === 'prepaid_expenses') return 'prepaid';
    // US-118: what the business owns to use, net of what it has used up.
    if (templateKey === 'fixed_assets' || templateKey === 'accumulated_depreciation') return 'fixed_assets';
    // Every other asset in a chart is money someone owes: invoices, a member's shares, a loan you gave.
    return 'owed_to_you';
  }
  if (type === 'liability') return moneyKind === 'credit_card' ? 'cards' : 'owed_by_you';
  if (type === 'equity') return 'equity';
  return null;
}

const monthRe = /^\d{4}-(0[1-9]|1[0-2])$/;
const lastDay = (month: string) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};
const nextOf = (month: string) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
};

/**
 * US-052 / FR-105, AC-10.1: what a month opens with, what moved in it, and what it carries into the
 * next — every figure summed from entries. A month's closing is the next month's opening by
 * construction, because both are the same sum split at the same boundary.
 */
@Injectable()
export class RolloverService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly requestDb: RequestDb,
  ) {}

  async rollover(userId: string, spaceId: string, month?: string): Promise<RolloverView> {
    const space = await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(this.clock.now());
    const m = month ?? today.slice(0, 7);
    if (!monthRe.test(m)) throw new AppError(HttpStatus.BAD_REQUEST, 'month_invalid', 'A month is written YYYY-MM.');
    const openingOn = `${m}-01`;
    if (openingOn > today) throw new AppError(HttpStatus.BAD_REQUEST, 'month_in_future', 'A month that has not begun carries nothing yet.');
    const end = lastDay(m);
    const closingOn = end < today ? end : today;

    // US-033: a household figure leaves out every private account, the reader's own included.
    return this.requestDb.forSpace(space.kind, async () => {
      const rows = await this.db.execute(sql`
        select a.id, a.code, a.name, a.template_key, a.type, a.money_kind,
               coalesce(sum(case when e.entry_date < ${openingOn} then x.signed end), 0)::text as opening,
               coalesce(sum(case when e.entry_date >= ${openingOn} and e.entry_date <= ${closingOn} then x.signed end), 0)::text as movement
          from accounts a
          left join (
            select l.account_id, l.entry_id, case when l.direction = 'debit' then l.amount_minor else -l.amount_minor end as signed
              from journal_lines l
          ) x on x.account_id = a.id
          left join journal_entries e on e.id = x.entry_id
         where a.space_id = ${spaceId} and a.is_group = false
         group by a.id
         order by a.code
      `).then((r) => r.rows as { id: string; code: string; name: string | null; template_key: string | null; type: AccountType; money_kind: MoneyKind | null; opening: string; movement: string }[]);

      const accounts: RolloverAccount[] = [];
      let result = 0n;
      for (const r of rows) {
        const opening = BigInt(r.opening);
        const movement = BigInt(r.movement);
        // Income and spending flow into the month's result; their debit-positive sum is spending minus income.
        if (r.type === 'income' || r.type === 'expense') {
          result -= movement;
          continue;
        }
        const group = groupOf(r.type, r.money_kind, r.template_key);
        if (!group) continue;
        // Money accounts are always shown; others only once they hold or move something.
        if (opening === 0n && movement === 0n && group !== 'money') continue;
        const sign = r.type === 'asset' ? 1n : -1n;
        accounts.push({
          id: r.id,
          code: r.code,
          name: r.name,
          templateKey: r.template_key,
          type: r.type,
          moneyKind: r.money_kind,
          group,
          openingMinor: (sign * opening).toString(),
          movementMinor: (sign * movement).toString(),
          closingMinor: (sign * (opening + movement)).toString(),
        });
      }

      const carry = GROUP_ORDER.flatMap((g) => {
        const of = accounts.filter((a) => a.group === g);
        if (of.length === 0) return [];
        return [{ group: g, openingMinor: of.reduce((s, a) => s + BigInt(a.openingMinor), 0n).toString(), closingMinor: of.reduce((s, a) => s + BigInt(a.closingMinor), 0n).toString() }];
      });
      const position = (key: 'openingMinor' | 'closingMinor') =>
        accounts.reduce((s, a) => (a.type === 'asset' ? s + BigInt(a[key]) : a.type === 'liability' ? s - BigInt(a[key]) : s), 0n).toString();

      return {
        month: m,
        openingOn,
        closingOn,
        complete: end < today,
        nextMonth: nextOf(m),
        accounts,
        carry,
        position: { openingMinor: position('openingMinor'), closingMinor: position('closingMinor') },
        resultMinor: result.toString(),
      };
    });
  }
}
