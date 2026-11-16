import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, eq, gte, lte, sql } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { accounts, budgets, User } from '../db/schema';
import { mergeTargets } from '../ledger/merge';
import { instancesBetween } from '../obligations/instances';
import { SpacesService } from '../spaces/spaces.service';
import { RequestDb } from '../db/request-db';

export interface BudgetLine {
  categoryAccountId: string;
  /** Set for this month; 0 when the line exists only because money carried in. */
  budgetMinor: string;
  /** Unused money brought from last month — only when last month's budget had rollover on (FR-046). */
  carriedInMinor: string;
  /** What this month allows: the budget plus what carried in. */
  availableMinor: string;
  /** What the ledger says was spent in the category this month, net of refunds and reversals. */
  actualMinor: string;
  /** Available less actual; negative when overspent. */
  remainingMinor: string;
  /** FR-047: dated obligations in this category this month, paid or not (skipped ones are not committed). */
  committedMinor: string;
  /** Whether what is left at month end carries into the next month. */
  rollover: boolean;
}

export interface BudgetMonth {
  month: string;
  lines: BudgetLine[];
  /** Spending this month in categories with no budget — shown, never hidden. */
  unbudgeted: { categoryAccountId: string; actualMinor: string }[];
  /**
   * AC-04.6: budget, committed, discretionary and actual as separate figures. Committed is the sum of
   * dated obligations in the month (FR-047), and discretionary is what the budget leaves after it.
   */
  totals: {
    budgetMinor: string;
    carriedInMinor: string;
    committedMinor: string;
    discretionaryMinor: string;
    actualMinor: string;
    remainingMinor: string;
    unbudgetedMinor: string;
  };
  committed: { connected: boolean };
}

/** How far back a chain of rollovers is followed. */
const ROLLOVER_MONTHS = 12;

/** `YYYY-MM` plus `delta` months. */
export function addMonths(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function lastDay(month: string): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
}

/**
 * US-022 / FR-046, FR-047. A budget per category per month, read against what the ledger says was
 * actually spent. Unused money stays where it was unless the person turns rollover on.
 */
@Injectable()
export class BudgetsService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly requestDb: RequestDb,
  ) {}

  async month(userId: string, spaceId: string, month?: string): Promise<BudgetMonth> {
    const space = await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    return this.requestDb.forSpace(space.kind, async () => {
      const m = month ?? new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(this.clock.now()).slice(0, 7);
      const first = addMonths(m, -ROLLOVER_MONTHS);

      const rows = await this.db
        .select()
        .from(budgets)
        .where(and(eq(budgets.spaceId, spaceId), gte(budgets.month, `${first}-01`), lte(budgets.month, `${m}-01`)));
      const actual = await this.actuals(spaceId, first, m);

      // Walk the months oldest first, so each month's carry is known before the next one needs it.
      const carry = new Map<string, bigint>();
      const budgetIn = (month: string) => new Map(rows.filter((r) => r.month.slice(0, 7) === month).map((r) => [r.categoryAccountId, r]));
      for (let k = first; k < m; k = addMonths(k, 1)) {
        const set = budgetIn(k);
        const next = new Map<string, bigint>();
        for (const [category, row] of set) {
          if (!row.rollover) continue;
          const left = row.amountMinor + (carry.get(category) ?? 0n) - (actual.get(`${k}:${category}`) ?? 0n);
          if (left > 0n) next.set(category, left);
        }
        carry.clear();
        for (const [c, v] of next) carry.set(c, v);
      }

      // FR-047: what the month's obligations commit, by category; a skipped instance commits nothing.
      const instances = (await instancesBetween(this.db, spaceId, `${m}-01`, lastDay(m), new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(this.clock.now()))).filter(
        (i) => i.state !== 'skipped',
      );
      const committedBy = new Map<string, bigint>();
      for (const i of instances) committedBy.set(i.categoryAccountId, (committedBy.get(i.categoryAccountId) ?? 0n) + BigInt(i.amountMinor));

      const set = budgetIn(m);
      const categories = new Set([...set.keys(), ...carry.keys()]);
      const lines: BudgetLine[] = [...categories].map((category) => {
        const row = set.get(category);
        const budget = row?.amountMinor ?? 0n;
        const carried = carry.get(category) ?? 0n;
        const spent = actual.get(`${m}:${category}`) ?? 0n;
        return {
          categoryAccountId: category,
          budgetMinor: budget.toString(),
          carriedInMinor: carried.toString(),
          availableMinor: (budget + carried).toString(),
          actualMinor: spent.toString(),
          remainingMinor: (budget + carried - spent).toString(),
          committedMinor: (committedBy.get(category) ?? 0n).toString(),
          rollover: row?.rollover ?? false,
        };
      });
      lines.sort((a, b) => (BigInt(b.availableMinor) > BigInt(a.availableMinor) ? 1 : BigInt(b.availableMinor) < BigInt(a.availableMinor) ? -1 : 0));

      const unbudgeted = [...actual.entries()]
        .filter(([key, v]) => key.startsWith(`${m}:`) && v !== 0n && !categories.has(key.slice(8)))
        .map(([key, v]) => ({ categoryAccountId: key.slice(8), actualMinor: v.toString() }))
        .sort((a, b) => (BigInt(b.actualMinor) > BigInt(a.actualMinor) ? 1 : -1));

      const sum = (pick: (l: BudgetLine) => string) => lines.reduce((s, l) => s + BigInt(pick(l)), 0n);
      const budgetTotal = sum((l) => l.budgetMinor);
      const carriedTotal = sum((l) => l.carriedInMinor);
      const committed = [...committedBy.values()].reduce((s, v) => s + v, 0n);
      const actualTotal = sum((l) => l.actualMinor);
      return {
        month: m,
        lines,
        unbudgeted,
        totals: {
          budgetMinor: budgetTotal.toString(),
          carriedInMinor: carriedTotal.toString(),
          committedMinor: committed.toString(),
          discretionaryMinor: (budgetTotal + carriedTotal - committed).toString(),
          actualMinor: actualTotal.toString(),
          remainingMinor: (budgetTotal + carriedTotal - actualTotal).toString(),
          unbudgetedMinor: unbudgeted.reduce((s, u) => s + BigInt(u.actualMinor), 0n).toString(),
        },
        committed: { connected: true },
      };
    });
  }

  /** Sets (or changes) one category's budget for a month. */
  async set(actor: User, spaceId: string, month: string, categoryAccountId: string, input: { amountMinor: string; rollover?: boolean }) {
    await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    const [category] = await this.db
      .select()
      .from(accounts)
      .where(and(eq(accounts.id, categoryAccountId), eq(accounts.spaceId, spaceId)));
    if (!category) throw new AppError(HttpStatus.NOT_FOUND, 'account_not_found', 'Unknown account for this space.');
    if (category.type !== 'expense') {
      throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_expense', 'A budget is set on an expense category.');
    }
    if (category.isGroup || category.archivedAt) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_postable', 'This category is not in use.');
    }
    const now = this.clock.now();
    await this.db
      .insert(budgets)
      .values({
        spaceId,
        categoryAccountId,
        month: `${month}-01`,
        amountMinor: BigInt(input.amountMinor),
        rollover: input.rollover ?? false,
        actorUserId: actor.id,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [budgets.spaceId, budgets.categoryAccountId, budgets.month],
        set: {
          amountMinor: BigInt(input.amountMinor),
          ...(input.rollover === undefined ? {} : { rollover: input.rollover }),
          actorUserId: actor.id,
          updatedAt: now,
        },
      });
    return this.month(actor.id, spaceId, month);
  }

  async remove(actor: User, spaceId: string, month: string, categoryAccountId: string): Promise<BudgetMonth> {
    await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    const removed = await this.db
      .delete(budgets)
      .where(and(eq(budgets.spaceId, spaceId), eq(budgets.categoryAccountId, categoryAccountId), eq(budgets.month, `${month}-01`)))
      .returning({ id: budgets.id });
    if (removed.length === 0) throw new AppError(HttpStatus.NOT_FOUND, 'budget_not_found', 'No budget for that category that month.');
    return this.month(actor.id, spaceId, month);
  }

  /** Starts a month from the one before: each budget not already set is copied, rollover included. */
  async copyPrevious(actor: User, spaceId: string, month: string): Promise<BudgetMonth & { copied: number }> {
    await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    const previous = await this.db
      .select()
      .from(budgets)
      .where(and(eq(budgets.spaceId, spaceId), eq(budgets.month, `${addMonths(month, -1)}-01`)));
    const live = previous.length
      ? await this.db
          .select({ id: accounts.id, archivedAt: accounts.archivedAt })
          .from(accounts)
          .where(eq(accounts.spaceId, spaceId))
      : [];
    const usable = new Set(live.filter((a) => !a.archivedAt).map((a) => a.id));
    const now = this.clock.now();
    const toCopy = previous.filter((p) => usable.has(p.categoryAccountId));
    const inserted = toCopy.length
      ? await this.db
          .insert(budgets)
          .values(
            toCopy.map((p) => ({
              spaceId,
              categoryAccountId: p.categoryAccountId,
              month: `${month}-01`,
              amountMinor: p.amountMinor,
              rollover: p.rollover,
              actorUserId: actor.id,
              createdAt: now,
              updatedAt: now,
            })),
          )
          .onConflictDoNothing()
          .returning({ id: budgets.id })
      : [];
    return { ...(await this.month(actor.id, spaceId, month)), copied: inserted.length };
  }

  /**
   * What each expense account actually took, per month, from the ledger itself: debits less credits
   * of its lines, by entry date. Refunds and reversals net out on their own dates.
   */
  private async actuals(spaceId: string, from: string, to: string): Promise<Map<string, bigint>> {
    const result = await this.db.execute(sql`
      select to_char(e.entry_date, 'YYYY-MM') as month, l.account_id as account,
             sum(case when l.direction = 'debit' then l.amount_minor else -l.amount_minor end)::text as net
        from journal_lines l
        join journal_entries e on e.id = l.entry_id
        join accounts a on a.id = l.account_id
       where e.space_id = ${spaceId}
         and a.type = 'expense'
         and e.entry_date between ${`${from}-01`} and ${lastDay(to)}
       group by 1, 2
    `);
    // DEV-027: what was spent in a merged category counts as the category it joined.
    const target = await mergeTargets(this.db, spaceId);
    const out = new Map<string, bigint>();
    for (const r of result.rows as { month: string; account: string; net: string }[]) {
      const key = `${r.month}:${target(r.account)}`;
      out.set(key, (out.get(key) ?? 0n) + BigInt(r.net));
    }
    return out;
  }
}
