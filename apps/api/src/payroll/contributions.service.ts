import { createHash } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { Privacy } from '../db/privacy';
import { accounts, contributionConfirmations, employees, journalEntries, journalLines, payrollContributions, payrollPayslips, payrollRuns, type User } from '../db/schema';
import { dbRefusal, isUniqueViolation } from '../ledger/ledger.service';
import { SpacesService } from '../spaces/spaces.service';

type ContributionRow = typeof payrollContributions.$inferSelect;
type ConfirmationRow = typeof contributionConfirmations.$inferSelect;

export interface ConfirmationView {
  id: string;
  reference: string;
  amountMinor: string;
  confirmedOn: string;
  createdAt: string;
}

/**
 * E20 / US-100: one month of TSS contributions. What the posted runs owe; the one payment that moved the
 * payable; and, apart from it, whether the TSS confirmed it (FR-213). A second confirmation is never applied:
 * it is kept as a conflict (FR-218, AC-20.5). Who an employee is affiliated with is never stated (FR-214).
 */
export interface ContributionMonth {
  period: string;
  /** The TSS owed by the month's posted runs: both shares, every employee. */
  owedMinor: string;
  employeeShareMinor: string;
  employerShareMinor: string;
  runs: number;
  employees: { id: string; name: string; employeeShareMinor: string; employerShareMinor: string }[];
  payment: { id: string; amountMinor: string; paidOn: string; account: { id: string; name: string | null; templateKey: string | null }; entryId: string } | null;
  /** Owed minus paid; above zero when a run was posted after the payment. */
  outstandingMinor: string;
  /** `owed`: not paid; `unconfirmed`: paid, nothing from the TSS yet; `confirmed`: the TSS confirmed it. */
  status: 'owed' | 'unconfirmed' | 'confirmed';
  confirmation: (ConfirmationView & { differenceMinor: string }) | null;
  /** Confirmations that arrived after the first — recorded, never applied. */
  conflicts: ConfirmationView[];
}

export interface PayInput {
  accountId: string;
  paidOn: string;
}

export interface ConfirmInput {
  reference: string;
  amountMinor: string;
  confirmedOn: string;
  /** For a month not yet paid: the account it was paid from, so the payment is recorded with it. */
  accountId?: string;
  paidOn?: string;
}

@Injectable()
export class ContributionsService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly privacy: Privacy,
  ) {}

  async months(userId: string, spaceId: string, year: number): Promise<ContributionMonth[]> {
    await this.business(userId, spaceId, 'ledger.read');
    const runs = (await this.db.select({ period: payrollRuns.period }).from(payrollRuns).where(and(eq(payrollRuns.spaceId, spaceId), eq(payrollRuns.status, 'finalised')))).map((r) => r.period);
    const paid = (await this.db.select({ period: payrollContributions.period }).from(payrollContributions).where(eq(payrollContributions.spaceId, spaceId))).map((r) => r.period);
    const periods = [...new Set([...runs, ...paid])].filter((p) => p.startsWith(`${year}-`)).sort().reverse();
    return Promise.all(periods.map((p) => this.month(spaceId, p)));
  }

  /** The payable moves once a month: paying again returns the payment already made. */
  async pay(actor: User, spaceId: string, period: string, input: PayInput): Promise<ContributionMonth> {
    const space = await this.business(actor.id, spaceId, 'ledger.post');
    const existing = await this.payment(spaceId, period);
    if (existing) return this.month(spaceId, period);
    if (input.paidOn > this.today(space.timezone)) throw new AppError(HttpStatus.BAD_REQUEST, 'date_in_future', 'A payment is recorded once it has been made.');
    const owed = await this.owed(spaceId, period);
    const total = owed.reduce((s, p) => s + p.employee + p.employer, 0n);
    if (total === 0n) throw new AppError(HttpStatus.CONFLICT, 'contribution_nothing_owed', 'No posted payroll owes the TSS for this month.', { period });
    const chart = await this.db.select().from(accounts).where(eq(accounts.spaceId, spaceId));
    const from = chart.find((a) => a.id === input.accountId);
    if (!from) return this.privacy.accountNotFound(actor.id, spaceId, input.accountId, 'post', HttpStatus.BAD_REQUEST);
    if ((from.moneyKind !== 'cash' && from.moneyKind !== 'bank') || from.archivedAt) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_money', 'The TSS is paid from cash or a bank account.');
    }
    const payable = chart.find((a) => a.templateKey === 'tss_payable');
    if (!payable) throw new AppError(HttpStatus.CONFLICT, 'payroll_account_missing', 'This business is missing a payroll account.', { key: 'tss_payable' });
    try {
      await this.db.transaction(async (tx) => {
        const now = this.clock.now();
        const key = `tss:${spaceId}:${period}`;
        const [entry] = await tx
          .insert(journalEntries)
          .values({
            spaceId,
            entryDate: input.paidOn,
            description: `TSS ${period}`,
            currency: space.functionalCurrency,
            source: 'manual',
            idempotencyKey: key,
            requestHash: createHash('sha256').update(key).digest('hex'),
            actorUserId: actor.id,
            createdAt: now,
          })
          .returning({ id: journalEntries.id });
        await tx.insert(journalLines).values([
          { entryId: entry!.id, lineNo: 1, accountId: payable.id, direction: 'debit', amountMinor: total },
          { entryId: entry!.id, lineNo: 2, accountId: from.id, direction: 'credit', amountMinor: total },
        ]);
        await tx.insert(payrollContributions).values({ spaceId, period, amountMinor: total, paidOn: input.paidOn, accountId: from.id, entryId: entry!.id, actorUserId: actor.id, createdAt: now });
      });
    } catch (err) {
      // Paid at the same moment elsewhere: that payment stands, and this one is not posted.
      if (isUniqueViolation(err)) return this.month(spaceId, period);
      throw dbRefusal(err) ?? err;
    }
    return this.month(spaceId, period);
  }

  /**
   * FR-218 / AC-20.5: the first confirmation confirms the month; any after it is recorded as a conflict and
   * changes nothing. A month not yet paid is paid with the first confirmation, if the account is given.
   */
  async confirm(actor: User, spaceId: string, period: string, idempotencyKey: string, input: ConfirmInput): Promise<{ outcome: 'confirmed' | 'conflict'; month: ContributionMonth }> {
    const space = await this.business(actor.id, spaceId, 'ledger.post');
    const replay = await this.replay(spaceId, idempotencyKey);
    if (replay) return replay;
    if (input.confirmedOn > this.today(space.timezone)) throw new AppError(HttpStatus.BAD_REQUEST, 'date_in_future', 'A confirmation is recorded once it has arrived.');
    let payment = await this.payment(spaceId, period);
    if (!payment) {
      if (!input.accountId) {
        throw new AppError(HttpStatus.CONFLICT, 'contribution_not_paid', 'This month is not paid yet; record the payment, or say which account paid it.', { period });
      }
      await this.pay(actor, spaceId, period, { accountId: input.accountId, paidOn: input.paidOn ?? input.confirmedOn });
      payment = (await this.payment(spaceId, period))!;
    }
    const row = { spaceId, contributionId: payment.id, reference: input.reference.trim(), amountMinor: BigInt(input.amountMinor), confirmedOn: input.confirmedOn, idempotencyKey, actorUserId: actor.id };
    const [first] = await this.db.select({ id: contributionConfirmations.id }).from(contributionConfirmations).where(and(eq(contributionConfirmations.contributionId, payment.id), eq(contributionConfirmations.outcome, 'confirmed')));
    let outcome: 'confirmed' | 'conflict' = first ? 'conflict' : 'confirmed';
    try {
      await this.db.insert(contributionConfirmations).values({ ...row, outcome, createdAt: this.clock.now() });
    } catch (err) {
      if (!isUniqueViolation(err)) throw dbRefusal(err) ?? err;
      // The same request at the same moment: one confirmation.
      const again = await this.replay(spaceId, idempotencyKey);
      if (again) return again;
      // Confirmed at the same moment elsewhere: this one is the second.
      outcome = 'conflict';
      await this.db.insert(contributionConfirmations).values({ ...row, outcome, createdAt: this.clock.now() });
    }
    return { outcome, month: await this.month(spaceId, period) };
  }

  private async replay(spaceId: string, idempotencyKey: string): Promise<{ outcome: 'confirmed' | 'conflict'; month: ContributionMonth } | null> {
    const [row] = await this.db
      .select({ outcome: contributionConfirmations.outcome, period: payrollContributions.period })
      .from(contributionConfirmations)
      .innerJoin(payrollContributions, eq(payrollContributions.id, contributionConfirmations.contributionId))
      .where(and(eq(contributionConfirmations.spaceId, spaceId), eq(contributionConfirmations.idempotencyKey, idempotencyKey)));
    return row ? { outcome: row.outcome, month: await this.month(spaceId, row.period) } : null;
  }

  private async month(spaceId: string, period: string): Promise<ContributionMonth> {
    const owed = await this.owed(spaceId, period);
    const payment = await this.payment(spaceId, period);
    const confirmations: ConfirmationRow[] = payment
      ? await this.db.select().from(contributionConfirmations).where(eq(contributionConfirmations.contributionId, payment.id)).orderBy(asc(contributionConfirmations.createdAt))
      : [];
    const [account] = payment ? await this.db.select({ id: accounts.id, name: accounts.name, templateKey: accounts.templateKey }).from(accounts).where(eq(accounts.id, payment.accountId)) : [];
    const employeeShare = owed.reduce((s, p) => s + p.employee, 0n);
    const employerShare = owed.reduce((s, p) => s + p.employer, 0n);
    const confirmed = confirmations.find((c) => c.outcome === 'confirmed');
    const view = (c: ConfirmationRow): ConfirmationView => ({ id: c.id, reference: c.reference, amountMinor: c.amountMinor.toString(), confirmedOn: c.confirmedOn, createdAt: c.createdAt.toISOString() });
    return {
      period,
      owedMinor: (employeeShare + employerShare).toString(),
      employeeShareMinor: employeeShare.toString(),
      employerShareMinor: employerShare.toString(),
      runs: new Set(owed.flatMap((p) => p.runs)).size,
      employees: owed.map((p) => ({ id: p.id, name: p.name, employeeShareMinor: p.employee.toString(), employerShareMinor: p.employer.toString() })),
      payment: payment && account ? { id: payment.id, amountMinor: payment.amountMinor.toString(), paidOn: payment.paidOn, account, entryId: payment.entryId } : null,
      outstandingMinor: (employeeShare + employerShare - (payment?.amountMinor ?? 0n)).toString(),
      status: !payment ? 'owed' : confirmed ? 'confirmed' : 'unconfirmed',
      confirmation: confirmed && payment ? { ...view(confirmed), differenceMinor: (confirmed.amountMinor - payment.amountMinor).toString() } : null,
      conflicts: confirmations.filter((c) => c.outcome === 'conflict').map(view),
    };
  }

  /** What each employee's posted payslips owe the TSS for the month, in both shares. */
  private async owed(spaceId: string, period: string) {
    const runs = await this.db.select({ id: payrollRuns.id }).from(payrollRuns).where(and(eq(payrollRuns.spaceId, spaceId), eq(payrollRuns.period, period), eq(payrollRuns.status, 'finalised')));
    if (runs.length === 0) return [];
    const slips = await this.db.select().from(payrollPayslips).where(inArray(payrollPayslips.runId, runs.map((r) => r.id)));
    const people = slips.length ? await this.db.select({ id: employees.id, name: employees.name }).from(employees).where(inArray(employees.id, [...new Set(slips.map((s) => s.employeeId))])) : [];
    return people
      .map((e) => {
        const mine = slips.filter((s) => s.employeeId === e.id);
        return {
          id: e.id,
          name: e.name,
          runs: mine.map((s) => s.runId),
          employee: mine.reduce((s, p) => s + p.sfsEmployeeMinor + p.afpEmployeeMinor, 0n),
          employer: mine.reduce((s, p) => s + p.sfsEmployerMinor + p.afpEmployerMinor, 0n),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name, 'es'));
  }

  private async payment(spaceId: string, period: string): Promise<ContributionRow | undefined> {
    const [row] = await this.db.select().from(payrollContributions).where(and(eq(payrollContributions.spaceId, spaceId), eq(payrollContributions.period, period)));
    return row;
  }

  private today(timezone: string): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(this.clock.now());
  }

  private async business(userId: string, spaceId: string, action: 'ledger.post' | 'ledger.read') {
    const space = await this.spaces.requirePermission(userId, spaceId, action);
    if (space.kind !== 'business') throw new AppError(HttpStatus.BAD_REQUEST, 'business_only', 'Payroll is for a business.');
    return space;
  }
}
