import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { accounts, debts, Goal, GoalEvent, GoalEventKind, goalEvents, GoalKind, goals, GoalStatus, journalLines, obligations, User } from '../db/schema';
import { isUniqueViolation } from '../ledger/ledger.service';
import { SpacesService } from '../spaces/spaces.service';
import { committedOutflows, Commitments } from './commitments';

export interface GoalInput {
  name: string;
  kind?: GoalKind;
  /** Emergency fund: months of commitments to cover; the amount is derived (FR-062). */
  months?: number;
  /** Required for a custom goal; never given for an emergency fund. */
  targetMinor?: string;
  targetDate: string;
  linkedAccountId?: string;
  note?: string;
}

export interface GoalEdit {
  name?: string;
  months?: number;
  targetMinor?: string;
  targetDate?: string;
  /** `null` unlinks the account. */
  linkedAccountId?: string | null;
  note?: string | null;
}

export interface GoalView {
  id: string;
  name: string;
  kind: GoalKind;
  months: number | null;
  /**
   * AC-06.2: for an emergency fund, how the target was reached — months × the space's monthly
   * commitments, line by line. It follows the obligations as they change.
   */
  derivation: (Commitments & { months: number }) | null;
  targetMinor: string;
  targetDate: string;
  linkedAccountId: string | null;
  status: GoalStatus;
  note: string | null;
  /** Whole calendar months from this month to the target's month; 0 in the target month or after it. */
  monthsLeft: number;
  /** Still open, and the date it was aimed at has passed. */
  pastDate: boolean;
  /**
   * FR-060 / AC-06.1: what is saved is the linked account's balance, read from the ledger each time —
   * there is no separate counter to fall out of step. `null` when no account is linked.
   */
  progress: { savedMinor: string; remainingMinor: string; percent: number; reached: boolean } | null;
  /**
   * FR-061: for an active goal with an account, still short and still on time, the even monthly
   * amount that reaches the target by its date — this month included, so it grows as the date nears
   * if nothing is put in.
   */
  setAside: { monthlyMinor: string; months: number } | null;
  /** FR-063 / AC-06.6: everything that happened to it, oldest first — a pause and its reason stay here. */
  history: { kind: GoalEventKind; reason: string | null; changes: Record<string, [unknown, unknown]> | null; at: string }[];
  createdAt: string;
}

/** Which actions each status allows, and where each one leads. */
const TRANSITIONS: Record<'pause' | 'resume' | 'achieve' | 'abandon' | 'reopen', { from: GoalStatus[]; to: GoalStatus; event: GoalEventKind }> = {
  pause: { from: ['active'], to: 'paused', event: 'paused' },
  resume: { from: ['paused'], to: 'active', event: 'resumed' },
  achieve: { from: ['active', 'paused'], to: 'achieved', event: 'achieved' },
  abandon: { from: ['active', 'paused'], to: 'abandoned', event: 'abandoned' },
  reopen: { from: ['achieved', 'abandoned'], to: 'active', event: 'reopened' },
};
export type GoalAction = keyof typeof TRANSITIONS;

const OPEN: GoalStatus[] = ['active', 'paused'];
const ORDER: Record<GoalStatus, number> = { active: 0, paused: 1, achieved: 2, abandoned: 3 };

/**
 * US-028 / FR-059, FR-063. A goal is a target amount by a date the person chose, optionally tied to
 * the account where the money sits. It can be paused (with its reason), resumed, achieved, abandoned
 * and reopened, and nothing that happened to it is ever lost (AC-06.6).
 */
@Injectable()
export class GoalsService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
  ) {}

  async create(actor: User, spaceId: string, idempotencyKey: string, input: GoalInput): Promise<GoalView> {
    const space = await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    const [replay] = await this.db
      .select()
      .from(goals)
      .where(and(eq(goals.spaceId, spaceId), eq(goals.idempotencyKey, idempotencyKey)));
    if (replay) return this.view(replay, this.today(space));
    if (input.linkedAccountId) await this.assertLinkable(spaceId, input.linkedAccountId);
    const kind = input.kind ?? 'custom';
    let target: bigint;
    if (kind === 'emergency_fund') {
      await this.assertNoOtherEmergencyFund(spaceId);
      target = BigInt(input.months!) * BigInt((await this.commitmentsOf(spaceId, this.today(space))).monthlyMinor);
      if (target <= 0n) {
        throw new AppError(HttpStatus.CONFLICT, 'no_commitments', 'Record your bills and payments first; the fund is measured in months of them.');
      }
    } else {
      target = BigInt(input.targetMinor!);
    }
    try {
      const id = await this.db.transaction(async (tx) => {
        const now = this.clock.now();
        const [row] = await tx
          .insert(goals)
          .values({
            spaceId,
            name: input.name,
            kind,
            months: kind === 'emergency_fund' ? input.months! : null,
            targetMinor: target,
            targetDate: input.targetDate,
            linkedAccountId: input.linkedAccountId ?? null,
            note: input.note ?? null,
            actorUserId: actor.id,
            idempotencyKey,
            createdAt: now,
            updatedAt: now,
          })
          .returning({ id: goals.id });
        await tx.insert(goalEvents).values({ goalId: row!.id, kind: 'created', actorUserId: actor.id, at: now });
        return row!.id;
      });
      return this.view(await this.goal(spaceId, id), this.today(space));
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      const [winner] = await this.db
        .select()
        .from(goals)
        .where(and(eq(goals.spaceId, spaceId), eq(goals.idempotencyKey, idempotencyKey)));
      return this.view(winner!, this.today(space));
    }
  }

  async list(userId: string, spaceId: string): Promise<GoalView[]> {
    const space = await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const rows = await this.db.select().from(goals).where(eq(goals.spaceId, spaceId)).orderBy(asc(goals.targetDate), asc(goals.createdAt));
    const balances = await this.balances(rows.flatMap((g) => (g.linkedAccountId ? [g.linkedAccountId] : [])));
    const commitments = rows.some((g) => g.kind === 'emergency_fund') ? await this.commitmentsOf(spaceId, this.today(space)) : undefined;
    const views = await Promise.all(rows.map((g) => this.view(g, this.today(space), balances, commitments)));
    return views.sort((a, b) => ORDER[a.status] - ORDER[b.status]);
  }

  async get(userId: string, spaceId: string, goalId: string): Promise<GoalView> {
    const space = await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    return this.view(await this.goal(spaceId, goalId), this.today(space));
  }

  /** Changes what the goal aims at; each changed field is recorded with what it was and what it became. */
  async edit(actor: User, spaceId: string, goalId: string, input: GoalEdit): Promise<GoalView> {
    const space = await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    const goal = await this.goal(spaceId, goalId);
    if (!OPEN.includes(goal.status)) {
      throw new AppError(HttpStatus.CONFLICT, 'goal_closed', 'Reopen the goal to change it.', { status: goal.status });
    }
    if (input.linkedAccountId) await this.assertLinkable(spaceId, input.linkedAccountId, goal.id);
    const emergency = goal.kind === 'emergency_fund';
    if (emergency && input.targetMinor !== undefined) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'target_derived', 'An emergency fund’s amount comes from its months; change the months.');
    }
    if (!emergency && input.months !== undefined) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'not_emergency_fund', 'Only an emergency fund is measured in months.');
    }
    const months = input.months ?? goal.months;
    const derivedTarget =
      emergency && input.months !== undefined ? BigInt(months!) * BigInt((await this.commitmentsOf(spaceId, this.today(space))).monthlyMinor) : null;
    if (derivedTarget !== null && derivedTarget <= 0n) {
      throw new AppError(HttpStatus.CONFLICT, 'no_commitments', 'Record your bills and payments first; the fund is measured in months of them.');
    }
    const next = {
      name: input.name ?? goal.name,
      months,
      targetMinor: derivedTarget ?? (input.targetMinor === undefined ? goal.targetMinor : BigInt(input.targetMinor)),
      targetDate: input.targetDate ?? goal.targetDate,
      linkedAccountId: input.linkedAccountId === undefined ? goal.linkedAccountId : input.linkedAccountId,
      note: input.note === undefined ? goal.note : input.note,
    };
    const changes: Record<string, [unknown, unknown]> = {};
    const before: Record<string, unknown> = { ...goal, targetMinor: goal.targetMinor.toString() };
    const after: Record<string, unknown> = { ...next, targetMinor: next.targetMinor.toString() };
    // An emergency fund's amount moves with the months; the months are what the person changed.
    for (const field of emergency ? ['name', 'months', 'targetDate', 'linkedAccountId', 'note'] : ['name', 'targetMinor', 'targetDate', 'linkedAccountId', 'note']) {
      if (before[field] !== after[field]) changes[field] = [before[field] ?? null, after[field] ?? null];
    }
    if (Object.keys(changes).length === 0) return this.view(goal, this.today(space));
    await this.db.transaction(async (tx) => {
      const now = this.clock.now();
      await tx.update(goals).set({ ...next, updatedAt: now }).where(eq(goals.id, goal.id));
      await tx.insert(goalEvents).values({ goalId: goal.id, kind: 'edited', changes, actorUserId: actor.id, at: now });
    });
    return this.view(await this.goal(spaceId, goalId), this.today(space));
  }

  /** Pause (with its reason, FR-063), resume, achieve, abandon or reopen — each one kept in the history. */
  async act(actor: User, spaceId: string, goalId: string, action: GoalAction, reason?: string): Promise<GoalView> {
    const space = await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    const goal = await this.goal(spaceId, goalId);
    const rule = TRANSITIONS[action];
    if (!rule.from.includes(goal.status)) {
      throw new AppError(HttpStatus.CONFLICT, 'goal_transition_invalid', `A ${goal.status} goal cannot be ${rule.to}.`, {
        status: goal.status,
        action,
      });
    }
    if (action === 'pause' && !reason?.trim()) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'reason_required', 'Say why the goal is paused.');
    }
    // Reopening must not leave two open goals counting the same account.
    if (action === 'reopen' && goal.linkedAccountId) await this.assertLinkable(spaceId, goal.linkedAccountId, goal.id);
    if (action === 'reopen' && goal.kind === 'emergency_fund') await this.assertNoOtherEmergencyFund(spaceId, goal.id);
    await this.db.transaction(async (tx) => {
      const now = this.clock.now();
      const updated = await tx
        .update(goals)
        .set({ status: rule.to, updatedAt: now })
        .where(and(eq(goals.id, goal.id), eq(goals.status, goal.status)))
        .returning({ id: goals.id });
      if (updated.length === 0) {
        throw new AppError(HttpStatus.CONFLICT, 'goal_transition_invalid', 'The goal changed meanwhile; try again.');
      }
      await tx.insert(goalEvents).values({ goalId: goal.id, kind: rule.event, reason: reason?.trim() || null, actorUserId: actor.id, at: now });
    });
    return this.view(await this.goal(spaceId, goalId), this.today(space));
  }

  // ---------------------------------------------------------------------------------------------

  /**
   * The account must be one of the space's money accounts, not a card, still in use — and not already
   * backing another open goal, or the same savings would be counted twice.
   */
  private async assertLinkable(spaceId: string, accountId: string, exceptGoalId?: string): Promise<void> {
    const [account] = await this.db
      .select()
      .from(accounts)
      .where(and(eq(accounts.id, accountId), eq(accounts.spaceId, spaceId)));
    if (!account) throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_found', 'Unknown account for this space.');
    if (!account.moneyKind || account.moneyKind === 'credit_card' || account.archivedAt) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_money', 'A goal is tied to an account where money is kept.');
    }
    // US-033: in a shared space a goal is the household's, so its progress cannot rest on one member's
    // private balance — that would show the balance to everyone.
    if (account.visibility !== 'space' && (await this.spaces.kindOf(spaceId)) !== 'personal') {
      throw new AppError(HttpStatus.BAD_REQUEST, 'account_private', 'Share this account with the household before tying a goal to it.');
    }
    const others = await this.db
      .select({ id: goals.id, name: goals.name })
      .from(goals)
      .where(
        and(
          eq(goals.linkedAccountId, accountId),
          inArray(goals.status, OPEN),
          ...(exceptGoalId ? [ne(goals.id, exceptGoalId)] : []),
        ),
      );
    if (others.length > 0) {
      throw new AppError(HttpStatus.CONFLICT, 'account_already_linked', 'Another open goal already counts this account.', {
        goalId: others[0]!.id,
        goalName: others[0]!.name,
      });
    }
  }

  /** US-030: the space's committed outflows in an average month, with each line that makes them up. */
  async commitments(userId: string, spaceId: string): Promise<Commitments> {
    const space = await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    return this.commitmentsOf(spaceId, this.today(space));
  }

  private async commitmentsOf(spaceId: string, today: string): Promise<Commitments> {
    const rows = await this.db
      .select({
        id: obligations.id,
        payee: obligations.payee,
        kind: obligations.kind,
        cadence: obligations.cadence,
        amountMinor: obligations.amountMinor,
        startsOn: obligations.startsOn,
        endsOn: obligations.endsOn,
        liabilityAccountId: debts.liabilityAccountId,
      })
      .from(obligations)
      .leftJoin(debts, eq(debts.id, obligations.debtId))
      .where(eq(obligations.spaceId, spaceId));
    // An instalment plan stops being a commitment once its debt is paid off.
    const liabilities = rows.flatMap((r) => (r.liabilityAccountId ? [r.liabilityAccountId] : []));
    const owed = await this.balances(liabilities);
    return committedOutflows(
      rows.map((r) => ({ ...r, debtSettled: r.liabilityAccountId !== null && -(owed.get(r.liabilityAccountId) ?? 0n) <= 0n })),
      today,
    );
  }

  /** One emergency fund per space: two would split the same months of safety. */
  private async assertNoOtherEmergencyFund(spaceId: string, exceptGoalId?: string): Promise<void> {
    const [other] = await this.db
      .select({ id: goals.id, name: goals.name })
      .from(goals)
      .where(
        and(
          eq(goals.spaceId, spaceId),
          eq(goals.kind, 'emergency_fund'),
          inArray(goals.status, OPEN),
          ...(exceptGoalId ? [ne(goals.id, exceptGoalId)] : []),
        ),
      );
    if (other) {
      throw new AppError(HttpStatus.CONFLICT, 'emergency_fund_exists', 'This space already has an open emergency fund.', { goalId: other.id, goalName: other.name });
    }
  }

  /** Ledger balances (debit minus credit) of the given accounts; linked money accounts are debit-normal. */
  private async balances(accountIds: string[]): Promise<Map<string, bigint>> {
    if (accountIds.length === 0) return new Map();
    const rows = await this.db
      .select({
        accountId: journalLines.accountId,
        net: sql<string>`(coalesce(sum(${journalLines.amountMinor}) filter (where ${journalLines.direction} = 'debit'), 0) - coalesce(sum(${journalLines.amountMinor}) filter (where ${journalLines.direction} = 'credit'), 0))::text`,
      })
      .from(journalLines)
      .where(inArray(journalLines.accountId, accountIds))
      .groupBy(journalLines.accountId);
    return new Map(rows.map((r) => [r.accountId, BigInt(r.net)]));
  }

  private async goal(spaceId: string, goalId: string): Promise<Goal> {
    const [row] = await this.db
      .select()
      .from(goals)
      .where(and(eq(goals.id, goalId), eq(goals.spaceId, spaceId)));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'goal_not_found', 'No goal with this id in the space.');
    return row;
  }

  private today(space: { timezone: string }): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(this.clock.now());
  }

  private async view(g: Goal, today: string, balances?: Map<string, bigint>, commitments?: Commitments): Promise<GoalView> {
    const derivation =
      g.kind === 'emergency_fund' ? { months: g.months!, ...(commitments ?? (await this.commitmentsOf(g.spaceId, today))) } : null;
    // FR-062: the emergency fund's target is its months of today's commitments, not a stored figure.
    const target = derivation ? BigInt(derivation.months) * BigInt(derivation.monthlyMinor) : g.targetMinor;
    const saved = g.linkedAccountId ? ((balances ?? (await this.balances([g.linkedAccountId]))).get(g.linkedAccountId) ?? 0n) : null;
    const events: GoalEvent[] = await this.db.select().from(goalEvents).where(eq(goalEvents.goalId, g.id)).orderBy(asc(goalEvents.seq));
    const [ty, tm] = g.targetDate.split('-').map(Number) as [number, number];
    const [cy, cm] = today.split('-').map(Number) as [number, number];
    const monthsLeft = Math.max(0, (ty - cy) * 12 + (tm - cm));
    const pastDate = OPEN.includes(g.status) && g.targetDate < today;
    const progress = saved === null ? null : measure(saved, target);
    const short = saved === null ? 0n : target - saved;
    const setAside =
      g.status === 'active' && saved !== null && short > 0n && !pastDate
        ? { monthlyMinor: ceilDiv(short, BigInt(monthsLeft + 1)).toString(), months: monthsLeft + 1 }
        : null;
    return {
      id: g.id,
      name: g.name,
      kind: g.kind,
      months: g.months,
      derivation,
      targetMinor: target.toString(),
      targetDate: g.targetDate,
      linkedAccountId: g.linkedAccountId,
      status: g.status,
      note: g.note,
      monthsLeft,
      pastDate,
      progress,
      setAside,
      history: events.map((e) => ({ kind: e.kind, reason: e.reason, changes: e.changes ?? null, at: e.at.toISOString() })),
      createdAt: g.createdAt.toISOString(),
    };
  }
}

const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;

/** Saved against the target; the percent is whole, floored, and held between 0 and 100. */
export function measure(saved: bigint, target: bigint): NonNullable<GoalView['progress']> {
  const remaining = target - saved;
  const percent = saved >= target ? 100 : saved <= 0n ? 0 : Number((saved * 100n) / target);
  return { savedMinor: saved.toString(), remainingMinor: (remaining > 0n ? remaining : 0n).toString(), percent, reached: saved >= target };
}
