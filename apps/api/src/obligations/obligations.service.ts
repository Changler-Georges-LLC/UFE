import type { NonWorkingDay } from '@ufe/shared';
import { HolidaysService } from '../calendar/holidays.service';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { accounts, debtRepayments, Obligation, ObligationCadence, obligationInstances, obligations, spends, User } from '../db/schema';
import { addDays, instanceDates } from '../income/schedule';
import { isUniqueViolation } from '../ledger/ledger.service';
import { SpacesService } from '../spaces/spaces.service';
import { SpendingService } from '../spending/spending.service';
import { DebtsService } from './debts.service';
import { DueInstance, instancesBetween, isOpen, toView } from './instances';
import { SharesService, ShareView } from './shares.service';

export interface ObligationInput {
  /** `family_support`: money sent to a relative (US-038) — the payee is who receives it. */
  kind: 'one_off' | 'recurring_bill' | 'subscription' | 'family_support';
  payee: string;
  amountMinor: string;
  /** Required for recurring kinds; a one-off is `once`. */
  cadence?: Exclude<ObligationCadence, 'once'>;
  dayOfMonth?: number;
  /** The first due date — for a one-off, its only one. */
  startsOn: string;
  /** The expense a payment posts to; family support, else "Otros gastos", when not chosen. */
  categoryAccountId?: string;
  note?: string;
  /** US-038 / FR-079: for family support sent abroad, the ISO 3166 country it goes to. */
  destinationCountry?: string;
}

export interface ObligationView {
  id: string;
  kind: Obligation['kind'];
  payee: string;
  amountMinor: string;
  categoryAccountId: string;
  cadence: ObligationCadence;
  dayOfMonth: number | null;
  startsOn: string;
  endsOn: string | null;
  note: string | null;
  destinationCountry: string | null;
  /** US-039: in a household, the members it belongs to and their shares. */
  shares: ShareView[];
  /** US-039 / FR-077: set when this request found the bill already recorded and joined it. */
  merged?: boolean;
  /** The next instance still owed, from today on, if there is one. */
  next: DueInstance | null;
  createdAt: string;
}

export interface ObligationsOutlook {
  asOf: string;
  through: string;
  /** Due today or coming up to `through`, still owed (US-027 builds on this). */
  dueSoon: DueInstance[];
  /** Passed with nothing recorded, oldest first — still owed, not forgotten. */
  lapsed: DueInstance[];
  /** Paid or skipped in the last 60 days, newest first. */
  settled: DueInstance[];
  obligations: ObligationView[];
  totals: { dueSoonMinor: string; lapsedMinor: string };
  /**
   * Quick win / Ley 139-97: the due dates above that fall on a weekend or a public holiday, keyed by
   * date — why, and the next working day. A bank or an office may only take the payment then.
   */
  nonWorkingDays: Record<string, NonWorkingDay>;
}

const LAPSED_LOOKBACK_DAYS = 180;
const SETTLED_LOOKBACK_DAYS = 60;

/**
 * US-023 / FR-049–FR-051, FR-058. Bills and subscriptions with their due dates. Each instance can be
 * paid through UFE (a purchase is recorded, AC-05.1's instance is settled in the same commit), marked
 * paid outside UFE (user-reported, no entry: AC-05.4), skipped with a reason (AC-05.5), or amended.
 */
@Injectable()
export class ObligationsService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly spending: SpendingService,
    private readonly debts: DebtsService,
    private readonly shares: SharesService,
    private readonly holidays: HolidaysService,
  ) {}

  async create(actor: User, spaceId: string, idempotencyKey: string, input: ObligationInput): Promise<ObligationView> {
    const space = await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    const today = this.today(space);
    const [replay] = await this.db
      .select()
      .from(obligations)
      .where(and(eq(obligations.spaceId, spaceId), eq(obligations.idempotencyKey, idempotencyKey)));
    if (replay) return this.view(replay, today);

    const cadence: ObligationCadence = input.kind === 'one_off' ? 'once' : (input.cadence ?? 'monthly');
    if (input.kind === 'one_off' && input.cadence) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'cadence_not_allowed', 'A one-off bill has a single date and no cadence.');
    }
    if ((cadence === 'monthly') !== (input.dayOfMonth !== undefined)) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'day_of_month_mismatch', 'A monthly bill needs its day; other cadences take none.');
    }
    if (input.destinationCountry && input.kind !== 'family_support') {
      throw new AppError(HttpStatus.BAD_REQUEST, 'country_not_allowed', 'Only support sent to a relative has a destination country.');
    }
    // US-039 / FR-077: the same bill another member already recorded joins it instead of doubling it.
    const duplicate = await this.shares.duplicateOf(space, actor, { kind: input.kind, payee: input.payee, amountMinor: input.amountMinor, cadence, startsOn: input.startsOn }, today);
    if (duplicate) {
      await this.shares.join(duplicate, actor);
      return { ...(await this.view(duplicate, today)), merged: true };
    }
    const category = await this.category(spaceId, input.categoryAccountId, input.kind === 'family_support');
    try {
      const [row] = await this.db
        .insert(obligations)
        .values({
          spaceId,
          kind: input.kind,
          payee: input.payee,
          amountMinor: BigInt(input.amountMinor),
          categoryAccountId: category,
          cadence,
          dayOfMonth: input.dayOfMonth ?? null,
          startsOn: input.startsOn,
          note: input.note ?? null,
          destinationCountry: input.destinationCountry ?? null,
          actorUserId: actor.id,
          idempotencyKey,
          createdAt: this.clock.now(),
        })
        .returning();
      await this.shares.attributeNew(this.db, space, row!, actor);
      return this.view(row!, today);
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      const [winner] = await this.db
        .select()
        .from(obligations)
        .where(and(eq(obligations.spaceId, spaceId), eq(obligations.idempotencyKey, idempotencyKey)));
      return this.view(winner!, today);
    }
  }

  async outlook(userId: string, spaceId: string, days: number): Promise<ObligationsOutlook> {
    const space = await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const today = this.today(space);
    const through = addDays(today, days);
    const all = await instancesBetween(this.db, spaceId, addDays(today, -LAPSED_LOOKBACK_DAYS), through, today);
    const dueSoon = all.filter((i) => i.state === 'due' || i.state === 'upcoming');
    const lapsed = all.filter((i) => i.state === 'lapsed');
    const since = addDays(today, -SETTLED_LOOKBACK_DAYS);
    const settled = all
      .filter((i) => (i.state === 'paid' || i.state === 'skipped') && (i.settledAt ?? '').slice(0, 10) >= since)
      .reverse();
    const rows = await this.db.select().from(obligations).where(eq(obligations.spaceId, spaceId)).orderBy(asc(obligations.createdAt));
    const sum = (list: DueInstance[]) => list.reduce((s, i) => s + BigInt(i.amountMinor), 0n).toString();
    return {
      asOf: today,
      through,
      dueSoon,
      lapsed,
      settled,
      obligations: await Promise.all(rows.map((o) => this.view(o, today))),
      totals: { dueSoonMinor: sum(dueSoon), lapsedMinor: sum(lapsed) },
      nonWorkingDays: await this.holidays.nonWorking([...dueSoon, ...lapsed].map((i) => i.dueOn)),
    };
  }

  async get(userId: string, spaceId: string, obligationId: string): Promise<ObligationView> {
    const space = await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    return this.view(await this.obligation(spaceId, obligationId), this.today(space));
  }

  /**
   * Pays an instance through UFE: a purchase is recorded (Dr the bill's category, Cr the account it
   * was paid from) and the instance is settled in the same commit. A retry with the same key replays.
   */
  async pay(
    actor: User,
    spaceId: string,
    idempotencyKey: string,
    obligationId: string,
    scheduledOn: string,
    input: { paymentAccountId: string; paidOn?: string; amountMinor?: string; principalMinor?: string },
    /** US-116: the provider confirmation this payment is — never from a request body, only from {@link confirm}. */
    confirmationFactId?: string,
  ): Promise<DueInstance> {
    const space = await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    const today = this.today(space);
    const o = await this.obligation(spaceId, obligationId);
    const current = await this.instance(o, scheduledOn, today);
    if (!isOpen(current)) {
      // The same key again is a retry of the payment that settled it: answer with the instance.
      const [earlier] = await this.db
        .select({ id: spends.id })
        .from(spends)
        .where(and(eq(spends.spaceId, spaceId), eq(spends.idempotencyKey, idempotencyKey)));
      if (earlier && earlier.id === current.spendId) return current;
      const [earlierRepayment] = await this.db
        .select({ id: debtRepayments.id })
        .from(debtRepayments)
        .where(and(eq(debtRepayments.spaceId, spaceId), eq(debtRepayments.idempotencyKey, idempotencyKey)));
      if (earlierRepayment && earlierRepayment.id === current.repaymentId) return current;
      throw alreadySettled();
    }
    const paidOn = input.paidOn ?? today;
    const settleWith = (link: { spendId?: string; repaymentId?: string }) => async (tx: SettleTx) => {
      const settle = {
        state: 'paid' as const,
        provenance: confirmationFactId ? ('provider_verified' as const) : ('ledger' as const),
        confirmationFactId: confirmationFactId ?? null,
        ...link,
        paidOn,
        actorUserId: actor.id,
        settledAt: this.clock.now(),
        updatedAt: this.clock.now(),
      };
      const updated = await tx
        .update(obligationInstances)
        .set(settle)
        .where(
          and(eq(obligationInstances.obligationId, o.id), eq(obligationInstances.dueOn, scheduledOn), eq(obligationInstances.state, 'open')),
        )
        .returning({ id: obligationInstances.id });
      if (updated.length === 0) {
        await tx.insert(obligationInstances).values({ spaceId, obligationId: o.id, dueOn: scheduledOn, ...settle });
      }
    };
    // US-024: an instalment is a debt repayment, split into principal and interest — not a purchase.
    if (o.kind === 'instalment_plan' && o.debtId) {
      try {
        await this.debts.repay(
          actor,
          spaceId,
          idempotencyKey,
          o.debtId,
          { paymentAccountId: input.paymentAccountId, paidOn, totalMinor: input.amountMinor ?? current.amountMinor, principalMinor: input.principalMinor },
          (tx, repaymentId) => settleWith({ repaymentId })(tx),
        );
      } catch (err) {
        if (isUniqueViolation(err)) throw alreadySettled();
        throw err;
      }
      return this.instance(o, scheduledOn, today);
    }
    try {
      await this.spending.record(
        actor,
        spaceId,
        idempotencyKey,
        {
          payee: o.payee,
          spentOn: paidOn,
          paymentAccountId: input.paymentAccountId,
          totalMinor: input.amountMinor ?? current.amountMinor,
          lines: [{ categoryAccountId: o.categoryAccountId, weight: 1 }],
        },
        async (tx, spendId) => {
          await settleWith({ spendId })(tx);
          // US-039 / AC-07.6: a shared bill's shares become what each member owes the household.
          await this.shares.charge(tx, space, o, scheduledOn, paidOn, BigInt(input.amountMinor ?? current.amountMinor), actor);
        },
      );
    } catch (err) {
      if (isUniqueViolation(err)) throw alreadySettled();
      throw err;
    }
    return this.instance(o, scheduledOn, today);
  }

  /** FR-058 / AC-05.4: paid outside UFE. Recorded as user-reported; no payment entry is created. */
  async markPaid(
    actor: User,
    spaceId: string,
    obligationId: string,
    scheduledOn: string,
    input: { paidOn?: string; note?: string },
  ): Promise<DueInstance> {
    const space = await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    const today = this.today(space);
    const o = await this.obligation(spaceId, obligationId);
    return this.settle(o, scheduledOn, today, actor, {
      state: 'paid',
      provenance: 'user_reported',
      paidOn: input.paidOn ?? today,
      note: input.note ?? null,
    });
  }

  /**
   * US-116 / FR-264: paid, as a payment provider confirmed. With an account, the purchase is posted from the
   * confirmation's amount and date as UFE's own payment would be; without one, nothing is posted — like a
   * payment reported elsewhere, but verified. Only a confirmed confirmation can do this (the database checks).
   */
  async confirm(
    actor: User,
    spaceId: string,
    obligationId: string,
    scheduledOn: string,
    c: { factId: string; paidOn: string; amountMinor: string; paymentAccountId?: string },
  ): Promise<DueInstance> {
    if (c.paymentAccountId) {
      return this.pay(actor, spaceId, `confirmation:${c.factId}`, obligationId, scheduledOn, { paymentAccountId: c.paymentAccountId, paidOn: c.paidOn, amountMinor: c.amountMinor }, c.factId);
    }
    const space = await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    const today = this.today(space);
    const o = await this.obligation(spaceId, obligationId);
    return this.settle(o, scheduledOn, today, actor, { state: 'paid', provenance: 'provider_verified', paidOn: c.paidOn, confirmationFactId: c.factId });
  }

  /** AC-05.5: skipped, with its reason — never quietly treated as paid. */
  async skip(actor: User, spaceId: string, obligationId: string, scheduledOn: string, reason: string): Promise<DueInstance> {
    const space = await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    const today = this.today(space);
    const o = await this.obligation(spaceId, obligationId);
    return this.settle(o, scheduledOn, today, actor, { state: 'skipped', skipReason: reason });
  }

  /** FR-051: change this instance only — this month's bill came higher, or it moved to another day. */
  async amend(
    actor: User,
    spaceId: string,
    obligationId: string,
    scheduledOn: string,
    input: { amountMinor?: string; dueOn?: string },
  ): Promise<DueInstance> {
    const space = await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    const today = this.today(space);
    const o = await this.obligation(spaceId, obligationId);
    const current = await this.instance(o, scheduledOn, today);
    if (!isOpen(current)) throw alreadySettled();
    const amended = {
      ...(input.amountMinor === undefined ? {} : { amendedAmountMinor: BigInt(input.amountMinor) }),
      ...(input.dueOn === undefined ? {} : { amendedDueOn: input.dueOn }),
      actorUserId: actor.id,
      updatedAt: this.clock.now(),
    };
    await this.db
      .insert(obligationInstances)
      .values({ spaceId, obligationId: o.id, dueOn: scheduledOn, state: 'open', ...amended })
      .onConflictDoUpdate({ target: [obligationInstances.obligationId, obligationInstances.dueOn], set: amended });
    return this.instance(o, scheduledOn, today);
  }

  /** Ends a recurring obligation — a cancelled subscription. Past instances and their outcomes stay. */
  async stop(actor: User, spaceId: string, obligationId: string, endsOn?: string): Promise<ObligationView> {
    const space = await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    const today = this.today(space);
    const o = await this.obligation(spaceId, obligationId);
    let end = endsOn ?? today;
    if (end < o.startsOn) {
      // Cancelled before its first date: it ends the day before it starts, so it never falls due — unless
      // something on it was already paid or skipped, which a cancellation must not erase.
      const [settled] = await this.db
        .select({ id: obligationInstances.id })
        .from(obligationInstances)
        .where(and(eq(obligationInstances.obligationId, o.id), inArray(obligationInstances.state, ['paid', 'skipped'])))
        .limit(1);
      if (settled) throw new AppError(HttpStatus.BAD_REQUEST, 'ends_before_start', 'It cannot end before it starts: something on it was already settled.');
      end = addDays(o.startsOn, -1);
    }
    if (o.endsOn && o.endsOn <= end) return this.view(o, today);
    const [row] = await this.db.update(obligations).set({ endsOn: end }).where(eq(obligations.id, o.id)).returning();
    return this.view(row!, today);
  }

  // ---------------------------------------------------------------------------------------------

  private async settle(
    o: Obligation,
    scheduledOn: string,
    today: string,
    actor: User,
    outcome: { state: 'paid' | 'skipped'; provenance?: 'user_reported' | 'provider_verified'; paidOn?: string; note?: string | null; skipReason?: string; confirmationFactId?: string },
  ): Promise<DueInstance> {
    const current = await this.instance(o, scheduledOn, today);
    if (!isOpen(current)) throw alreadySettled();
    const settle = { ...outcome, actorUserId: actor.id, settledAt: this.clock.now(), updatedAt: this.clock.now() };
    const updated = await this.db
      .update(obligationInstances)
      .set(settle)
      .where(
        and(eq(obligationInstances.obligationId, o.id), eq(obligationInstances.dueOn, scheduledOn), eq(obligationInstances.state, 'open')),
      )
      .returning({ id: obligationInstances.id });
    if (updated.length === 0) {
      try {
        await this.db.insert(obligationInstances).values({ spaceId: o.spaceId, obligationId: o.id, dueOn: scheduledOn, ...settle });
      } catch (err) {
        if (isUniqueViolation(err)) throw alreadySettled();
        throw err;
      }
    }
    return this.instance(o, scheduledOn, today);
  }

  /** The instance on a scheduled date, or a typed refusal when the schedule has no such date. */
  private async instance(o: Obligation, scheduledOn: string, today: string): Promise<DueInstance> {
    if (instanceDates(o, scheduledOn, scheduledOn).length === 0) {
      throw new AppError(HttpStatus.NOT_FOUND, 'instance_not_found', 'This obligation is not due on that date.');
    }
    const [row] = await this.db
      .select()
      .from(obligationInstances)
      .where(and(eq(obligationInstances.obligationId, o.id), eq(obligationInstances.dueOn, scheduledOn)));
    return toView(o, scheduledOn, row, today);
  }

  private async obligation(spaceId: string, obligationId: string): Promise<Obligation> {
    const [row] = await this.db
      .select()
      .from(obligations)
      .where(and(eq(obligations.id, obligationId), eq(obligations.spaceId, spaceId)));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'obligation_not_found', 'No obligation with this id in the space.');
    return row;
  }

  private async category(spaceId: string, accountId?: string, support = false): Promise<string> {
    const chart = await this.db.select().from(accounts).where(eq(accounts.spaceId, spaceId));
    const byKey = (key: string) => chart.find((a) => a.templateKey === key && !a.archivedAt);
    // US-038: support goes to "Ayuda familiar" where the chart has it, or to dependents.
    const fallback = (support ? (byKey('family_support') ?? byKey('dependents')) : undefined) ?? byKey('other_expense');
    const account = accountId ? chart.find((a) => a.id === accountId) : fallback;
    if (!account) throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_found', 'Unknown account for this space.');
    if (account.type !== 'expense') {
      throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_expense', 'A bill is paid from an expense category.');
    }
    if (account.isGroup || account.archivedAt) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_postable', 'This category is not in use.');
    }
    return account.id;
  }

  private today(space: { timezone: string }): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(this.clock.now());
  }

  private async view(o: Obligation, today: string): Promise<ObligationView> {
    const [next] = (await instancesBetween(this.db, o.spaceId, today, addDays(today, 400), today, [o.id])).filter(isOpen);
    return {
      id: o.id,
      kind: o.kind,
      payee: o.payee,
      amountMinor: o.amountMinor.toString(),
      categoryAccountId: o.categoryAccountId,
      cadence: o.cadence,
      dayOfMonth: o.dayOfMonth,
      startsOn: o.startsOn,
      endsOn: o.endsOn,
      note: o.note,
      destinationCountry: o.destinationCountry,
      shares: (await this.shares.sharesOf([o.id])).get(o.id) ?? [],
      next: next ?? null,
      createdAt: o.createdAt.toISOString(),
    };
  }
}

type SettleTx = Parameters<Parameters<Database['transaction']>[0]>[0];

const alreadySettled = () => new AppError(HttpStatus.CONFLICT, 'already_settled', 'This instance was already paid or skipped.');
