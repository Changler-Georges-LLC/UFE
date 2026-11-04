import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, gte, inArray, lte } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import {
  accounts,
  ExpectedIncome,
  expectedIncome,
  IncomeCadence,
  IncomeRule,
  incomeRecords,
  incomeRules,
  User,
} from '../db/schema';
import { isUniqueViolation } from '../ledger/ledger.service';
import { SpacesService } from '../spaces/spaces.service';
import { IncomeService } from './income.service';
import { addDays, instanceDates } from './schedule';

/** An expected amount, from a one-off or one instance of a rule. */
export interface ExpectedItem {
  /** Stable across reads: `one:<id>` or `rule:<ruleId>:<dueOn>`. */
  key: string;
  expectedId: string | null;
  ruleId: string | null;
  source: string;
  dueOn: string;
  amountMinor: string;
  categoryAccountId: string;
  /** `missed` is an expected amount whose date has passed with nothing recorded (AC-04.7). */
  state: 'expected' | 'missed' | 'received' | 'skipped';
  skipReason: string | null;
  incomeRecordId: string | null;
  /** What actually arrived, when it differs from what was expected. */
  receivedMinor: string | null;
  settledAt: string | null;
}

export interface IncomeRuleView {
  id: string;
  source: string;
  amountMinor: string;
  cadence: IncomeCadence;
  dayOfMonth: number | null;
  startsOn: string;
  endsOn: string | null;
  categoryAccountId: string;
  /** The next instance still to come, if the rule runs on. */
  nextDueOn: string | null;
}

export interface IncomeOutlook {
  asOf: string;
  through: string;
  /** Expected from today to `through`. Never money you can spend (FR-040). */
  upcoming: ExpectedItem[];
  /** Findings: dates that passed with nothing recorded, oldest first. Not zero income — a gap. */
  missed: ExpectedItem[];
  /** Received or skipped in the last 60 days, by due date, newest first. */
  settled: ExpectedItem[];
  rules: IncomeRuleView[];
  totals: { upcomingMinor: string; missedMinor: string };
}

export interface ExpectedInput {
  source: string;
  dueOn: string;
  amountMinor: string;
  categoryAccountId?: string;
}

export interface RuleInput {
  source: string;
  amountMinor: string;
  cadence: IncomeCadence;
  dayOfMonth?: number;
  startsOn: string;
  categoryAccountId?: string;
}

export interface ReceiveInput {
  depositAccountId: string;
  /** Defaults to today. */
  receivedOn?: string;
  /** Defaults to the expected amount; what arrived may differ. */
  amountMinor?: string;
}

export type Target = { expectedId: string } | { ruleId: string; dueOn: string };

/** How far back a missed instance is still worth raising. */
const MISSED_LOOKBACK_DAYS = 180;
const SETTLED_LOOKBACK_DAYS = 60;

/**
 * US-019 / FR-040, FR-041. Expected income is marked as expected and never counts as money you can
 * spend. A recurring rule produces dated instances; one that passes with nothing recorded is raised
 * as a gap, not read as zero income (AC-04.7). Marking an instance received posts the real income
 * and settles the expectation in one commit.
 */
@Injectable()
export class ExpectedIncomeService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly income: IncomeService,
  ) {}

  async expect(actor: User, spaceId: string, idempotencyKey: string, input: ExpectedInput): Promise<ExpectedItem> {
    const space = await this.writable(actor, spaceId);
    const [replay] = await this.db
      .select()
      .from(expectedIncome)
      .where(and(eq(expectedIncome.spaceId, spaceId), eq(expectedIncome.idempotencyKey, idempotencyKey)));
    if (replay) return this.oneOffView(replay, this.today(space));
    const category = await this.category(spaceId, input.categoryAccountId);
    try {
      const [row] = await this.db
        .insert(expectedIncome)
        .values({
          spaceId,
          source: input.source,
          dueOn: input.dueOn,
          amountMinor: BigInt(input.amountMinor),
          categoryAccountId: category,
          state: 'expected',
          actorUserId: actor.id,
          idempotencyKey,
          createdAt: this.clock.now(),
        })
        .returning();
      return this.oneOffView(row!, this.today(space));
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      const [winner] = await this.db
        .select()
        .from(expectedIncome)
        .where(and(eq(expectedIncome.spaceId, spaceId), eq(expectedIncome.idempotencyKey, idempotencyKey)));
      return this.oneOffView(winner!, this.today(space));
    }
  }

  async createRule(actor: User, spaceId: string, idempotencyKey: string, input: RuleInput): Promise<IncomeRuleView> {
    const space = await this.writable(actor, spaceId);
    const today = this.today(space);
    const [replay] = await this.db
      .select()
      .from(incomeRules)
      .where(and(eq(incomeRules.spaceId, spaceId), eq(incomeRules.idempotencyKey, idempotencyKey)));
    if (replay) return this.ruleView(replay, today);
    if ((input.cadence === 'monthly') !== (input.dayOfMonth !== undefined)) {
      throw new AppError(
        HttpStatus.BAD_REQUEST,
        'day_of_month_mismatch',
        'A monthly income needs its day of the month; the other cadences take none.',
      );
    }
    const category = await this.category(spaceId, input.categoryAccountId);
    try {
      const [row] = await this.db
        .insert(incomeRules)
        .values({
          spaceId,
          source: input.source,
          amountMinor: BigInt(input.amountMinor),
          cadence: input.cadence,
          dayOfMonth: input.dayOfMonth ?? null,
          startsOn: input.startsOn,
          categoryAccountId: category,
          actorUserId: actor.id,
          idempotencyKey,
          createdAt: this.clock.now(),
        })
        .returning();
      return this.ruleView(row!, today);
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      const [winner] = await this.db
        .select()
        .from(incomeRules)
        .where(and(eq(incomeRules.spaceId, spaceId), eq(incomeRules.idempotencyKey, idempotencyKey)));
      return this.ruleView(winner!, today);
    }
  }

  /** Ends a rule: no instances after `endsOn` (default today). Past instances and their outcomes stay. */
  async stopRule(actor: User, spaceId: string, ruleId: string, endsOn?: string): Promise<IncomeRuleView> {
    const space = await this.writable(actor, spaceId);
    const today = this.today(space);
    const rule = await this.rule(spaceId, ruleId);
    const end = endsOn ?? today;
    if (end < rule.startsOn) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'ends_before_start', 'A rule cannot end before it starts.');
    }
    if (rule.endsOn && rule.endsOn <= end) return this.ruleView(rule, today);
    const [row] = await this.db.update(incomeRules).set({ endsOn: end }).where(eq(incomeRules.id, ruleId)).returning();
    return this.ruleView(row!, today);
  }

  /**
   * The expected amount arrived: post it as income (Dr money account, Cr the expected category)
   * and settle the expectation, in one commit. Retrying with the same key returns the same item.
   */
  async receive(actor: User, spaceId: string, idempotencyKey: string, target: Target, input: ReceiveInput): Promise<ExpectedItem> {
    const space = await this.writable(actor, spaceId);
    const today = this.today(space);
    const [already] = await this.db
      .select({ id: incomeRecords.id })
      .from(incomeRecords)
      .where(and(eq(incomeRecords.spaceId, spaceId), eq(incomeRecords.idempotencyKey, idempotencyKey)));
    if (already) {
      const [settled] = await this.db.select().from(expectedIncome).where(eq(expectedIncome.incomeRecordId, already.id));
      if (settled) return this.settledView(settled, await this.receivedAmounts([settled]));
    }

    const open = await this.openTarget(spaceId, target);
    const amountMinor = input.amountMinor ?? open.amountMinor.toString();
    try {
      await this.income.record(
        actor,
        spaceId,
        idempotencyKey,
        {
          source: open.source,
          receivedOn: input.receivedOn ?? today,
          amountMinor,
          depositAccountId: input.depositAccountId,
          categoryAccountId: open.categoryAccountId,
        },
        async (tx, incomeRecordId) => {
          const settle = { state: 'received' as const, incomeRecordId, settledAt: this.clock.now() };
          if ('expectedId' in target) {
            const updated = await tx
              .update(expectedIncome)
              .set(settle)
              .where(and(eq(expectedIncome.id, target.expectedId), eq(expectedIncome.state, 'expected')))
              .returning({ id: expectedIncome.id });
            if (updated.length === 0) throw alreadySettled();
          } else {
            await tx.insert(expectedIncome).values({
              spaceId,
              ruleId: target.ruleId,
              source: open.source,
              dueOn: target.dueOn,
              amountMinor: open.amountMinor,
              categoryAccountId: open.categoryAccountId,
              actorUserId: actor.id,
              createdAt: this.clock.now(),
              ...settle,
            });
          }
        },
      );
    } catch (err) {
      // Someone settled the same instance a moment earlier with another key.
      if (isUniqueViolation(err)) throw alreadySettled();
      throw err;
    }
    const [record] = await this.db
      .select({ id: incomeRecords.id })
      .from(incomeRecords)
      .where(and(eq(incomeRecords.spaceId, spaceId), eq(incomeRecords.idempotencyKey, idempotencyKey)));
    const [settled] = await this.db.select().from(expectedIncome).where(eq(expectedIncome.incomeRecordId, record!.id));
    return this.settledView(settled!, await this.receivedAmounts([settled!]));
  }

  /** It will not come — the client cancelled, the job ended. The reason is kept; nothing posts. */
  async skip(actor: User, spaceId: string, target: Target, reason: string): Promise<ExpectedItem> {
    await this.writable(actor, spaceId);
    const open = await this.openTarget(spaceId, target);
    const settle = { state: 'skipped' as const, skipReason: reason, settledAt: this.clock.now() };
    try {
      if ('expectedId' in target) {
        const [row] = await this.db
          .update(expectedIncome)
          .set(settle)
          .where(and(eq(expectedIncome.id, target.expectedId), eq(expectedIncome.state, 'expected')))
          .returning();
        if (!row) throw alreadySettled();
        return this.settledView(row);
      }
      const [row] = await this.db
        .insert(expectedIncome)
        .values({
          spaceId,
          ruleId: target.ruleId,
          source: open.source,
          dueOn: target.dueOn,
          amountMinor: open.amountMinor,
          categoryAccountId: open.categoryAccountId,
          actorUserId: actor.id,
          createdAt: this.clock.now(),
          ...settle,
        })
        .returning();
      return this.settledView(row!);
    } catch (err) {
      if (isUniqueViolation(err)) throw alreadySettled();
      throw err;
    }
  }

  async outlook(userId: string, spaceId: string, days: number): Promise<IncomeOutlook> {
    const space = await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const today = this.today(space);
    const through = addDays(today, days);
    const lookback = addDays(today, -MISSED_LOOKBACK_DAYS);
    const settledSince = addDays(today, -SETTLED_LOOKBACK_DAYS);

    const [rows, rules] = await Promise.all([
      this.db
        .select()
        .from(expectedIncome)
        .where(and(eq(expectedIncome.spaceId, spaceId), gte(expectedIncome.dueOn, lookback), lte(expectedIncome.dueOn, through)))
        .orderBy(asc(expectedIncome.dueOn)),
      this.db.select().from(incomeRules).where(eq(incomeRules.spaceId, spaceId)).orderBy(asc(incomeRules.createdAt)),
    ]);
    const received = await this.receivedAmounts(rows);

    const items: ExpectedItem[] = rows.filter((r) => r.ruleId === null).map((r) => this.oneOffView(r, today, received));
    const settledInstances = new Map(rows.filter((r) => r.ruleId).map((r) => [`${r.ruleId}:${r.dueOn}`, r]));
    for (const rule of rules) {
      for (const dueOn of instanceDates(rule, lookback, through)) {
        const settled = settledInstances.get(`${rule.id}:${dueOn}`);
        items.push(settled ? this.settledView(settled, received) : this.instanceView(rule, dueOn, today));
      }
    }
    const byDate = (a: ExpectedItem, b: ExpectedItem) => a.dueOn.localeCompare(b.dueOn) || a.source.localeCompare(b.source);
    const upcoming = items.filter((i) => i.state === 'expected').sort(byDate);
    const missed = items.filter((i) => i.state === 'missed').sort(byDate);
    const settled = items
      // Recently settled means settled lately, whatever the date it was due.
      .filter((i) => (i.state === 'received' || i.state === 'skipped') && (i.settledAt ?? '').slice(0, 10) >= settledSince)
      .sort((a, b) => byDate(b, a));
    const sum = (list: ExpectedItem[]) => list.reduce((s, i) => s + BigInt(i.amountMinor), 0n).toString();
    return {
      asOf: today,
      through,
      upcoming,
      missed,
      settled,
      rules: rules.map((r) => this.ruleView(r, today)),
      totals: { upcomingMinor: sum(upcoming), missedMinor: sum(missed) },
    };
  }

  // ---------------------------------------------------------------------------------------------

  private async writable(actor: User, spaceId: string) {
    const space = await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    if (space.kind !== 'personal') {
      throw new AppError(HttpStatus.BAD_REQUEST, 'income_personal_only', 'This income is recorded in your personal space.');
    }
    return space;
  }

  private today(space: { timezone: string }): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(this.clock.now());
  }

  /** The income account an expectation will credit; "Trabajo independiente" unless chosen. */
  private async category(spaceId: string, accountId?: string): Promise<string> {
    const chart = await this.db.select().from(accounts).where(eq(accounts.spaceId, spaceId));
    const account = accountId ? chart.find((a) => a.id === accountId) : chart.find((a) => a.templateKey === 'freelance_income');
    if (!account) throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_found', 'Unknown account for this space.');
    if (account.type !== 'income') {
      throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_income', 'Income is credited to an income account.');
    }
    if (account.isGroup || account.archivedAt) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_postable', 'This account cannot receive entries.');
    }
    return account.id;
  }

  private async rule(spaceId: string, ruleId: string): Promise<IncomeRule> {
    const [rule] = await this.db
      .select()
      .from(incomeRules)
      .where(and(eq(incomeRules.id, ruleId), eq(incomeRules.spaceId, spaceId)));
    if (!rule) throw new AppError(HttpStatus.NOT_FOUND, 'rule_not_found', 'No income rule with this id in the space.');
    return rule;
  }

  /** The still-open expectation a receive or skip acts on, or a typed refusal. */
  private async openTarget(
    spaceId: string,
    target: Target,
  ): Promise<{ source: string; amountMinor: bigint; categoryAccountId: string }> {
    if ('expectedId' in target) {
      const [row] = await this.db
        .select()
        .from(expectedIncome)
        .where(and(eq(expectedIncome.id, target.expectedId), eq(expectedIncome.spaceId, spaceId)));
      if (!row || row.ruleId) throw new AppError(HttpStatus.NOT_FOUND, 'expected_not_found', 'Nothing expected with this id.');
      if (row.state !== 'expected') throw alreadySettled();
      return row;
    }
    const rule = await this.rule(spaceId, target.ruleId);
    // An instance is real only if the rule produces that date; a future one can be settled early.
    if (instanceDates(rule, target.dueOn, target.dueOn).length === 0) {
      throw new AppError(HttpStatus.NOT_FOUND, 'instance_not_found', 'This rule expects nothing on that date.');
    }
    const [settled] = await this.db
      .select({ id: expectedIncome.id })
      .from(expectedIncome)
      .where(and(eq(expectedIncome.ruleId, rule.id), eq(expectedIncome.dueOn, target.dueOn)));
    if (settled) throw alreadySettled();
    return rule;
  }

  private async receivedAmounts(rows: ExpectedIncome[]): Promise<Map<string, bigint>> {
    const ids = rows.map((r) => r.incomeRecordId).filter((id): id is string => id !== null);
    if (ids.length === 0) return new Map();
    const records = await this.db
      .select({ id: incomeRecords.id, amount: incomeRecords.amountMinor })
      .from(incomeRecords)
      .where(inArray(incomeRecords.id, ids));
    return new Map(records.map((r) => [r.id, r.amount]));
  }

  private oneOffView(row: ExpectedIncome, today: string, received = new Map<string, bigint>()): ExpectedItem {
    if (row.state !== 'expected') return this.settledView(row, received);
    return {
      key: `one:${row.id}`,
      expectedId: row.id,
      ruleId: null,
      source: row.source,
      dueOn: row.dueOn,
      amountMinor: row.amountMinor.toString(),
      categoryAccountId: row.categoryAccountId,
      state: row.dueOn < today ? 'missed' : 'expected',
      skipReason: null,
      incomeRecordId: null,
      receivedMinor: null,
      settledAt: null,
    };
  }

  private settledView(row: ExpectedIncome, received = new Map<string, bigint>()): ExpectedItem {
    const got = row.incomeRecordId ? received.get(row.incomeRecordId) : undefined;
    return {
      key: row.ruleId ? `rule:${row.ruleId}:${row.dueOn}` : `one:${row.id}`,
      expectedId: row.ruleId ? null : row.id,
      ruleId: row.ruleId,
      source: row.source,
      dueOn: row.dueOn,
      amountMinor: row.amountMinor.toString(),
      categoryAccountId: row.categoryAccountId,
      state: row.state === 'skipped' ? 'skipped' : 'received',
      skipReason: row.skipReason,
      incomeRecordId: row.incomeRecordId,
      receivedMinor: got !== undefined && got !== row.amountMinor ? got.toString() : null,
      settledAt: row.settledAt?.toISOString() ?? null,
    };
  }

  private instanceView(rule: IncomeRule, dueOn: string, today: string): ExpectedItem {
    return {
      key: `rule:${rule.id}:${dueOn}`,
      expectedId: null,
      ruleId: rule.id,
      source: rule.source,
      dueOn,
      amountMinor: rule.amountMinor.toString(),
      categoryAccountId: rule.categoryAccountId,
      state: dueOn < today ? 'missed' : 'expected',
      skipReason: null,
      incomeRecordId: null,
      receivedMinor: null,
      settledAt: null,
    };
  }

  private ruleView(rule: IncomeRule, today: string): IncomeRuleView {
    const [next] = instanceDates(rule, today, addDays(today, 400));
    return {
      id: rule.id,
      source: rule.source,
      amountMinor: rule.amountMinor.toString(),
      cadence: rule.cadence,
      dayOfMonth: rule.dayOfMonth,
      startsOn: rule.startsOn,
      endsOn: rule.endsOn,
      categoryAccountId: rule.categoryAccountId,
      nextDueOn: next ?? null,
    };
  }
}

const alreadySettled = () =>
  new AppError(HttpStatus.CONFLICT, 'already_settled', 'This expected income was already marked received or skipped.');
