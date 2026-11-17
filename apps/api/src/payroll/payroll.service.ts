import { createHash } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { type PayFrequency, payrollFigures, taxIdCheckDigitOk } from '@ufe/shared';
import { and, asc, desc, eq, inArray, lte } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { accounts, employees, employeeTerms, journalEntries, journalLines, payrollPayslips, payrollRuns, ruleSets, type User } from '../db/schema';
import { dbRefusal, isUniqueViolation } from '../ledger/ledger.service';
import { RulesService } from '../rules/rules.service';
import { SpacesService } from '../spaces/spaces.service';

type EmployeeRow = typeof employees.$inferSelect;
type TermsRow = typeof employeeTerms.$inferSelect;
type RunRow = typeof payrollRuns.$inferSelect;
type PayslipRow = typeof payrollPayslips.$inferSelect;

export interface EmployeeInput {
  name: string;
  taxId?: string;
  startedOn: string;
  monthlySalaryMinor: string;
  frequency: PayFrequency;
}

export interface TermsView {
  id: string;
  effectiveFrom: string;
  monthlySalaryMinor: string;
  frequency: PayFrequency;
}

export interface EmployeeView {
  id: string;
  name: string;
  taxId: string | null;
  startedOn: string;
  endedOn: string | null;
  /** The terms in force today; null before the first takes effect. */
  current: TermsView | null;
  /** FR-217: every change, newest first. */
  terms: TermsView[];
}

export interface RuleRef {
  id: string;
  version: number;
  title: string;
}

export interface PayrollPayslipView {
  id: string;
  employee: { id: string; name: string };
  termsId: string;
  grossMinor: string;
  sfsEmployeeMinor: string;
  afpEmployeeMinor: string;
  isrMinor: string;
  netMinor: string;
  sfsEmployerMinor: string;
  afpEmployerMinor: string;
  /** US-099: what the employee costs — gross plus the employer's contributions; never the same as net. */
  employerCostMinor: string;
  /** FR-209: the rule sets that produced it. */
  tss: RuleRef;
  isr: RuleRef;
}

export interface PayrollRunView {
  id: string;
  period: string;
  frequency: PayFrequency;
  part: number;
  payDate: string;
  status: 'draft' | 'finalised';
  tss: RuleRef;
  isr: RuleRef;
  /** Whether a professional has signed both rule sets; until then every figure is an estimate. */
  signed: boolean;
  grossMinor: string;
  employeeDeductionsMinor: string;
  netMinor: string;
  employerContributionsMinor: string;
  employerCostMinor: string;
  entryId: string | null;
  finalisedAt: string | null;
  payslips: PayrollPayslipView[];
}

export interface RunInput {
  period: string;
  frequency: PayFrequency;
  part?: 1 | 2;
  payDate: string;
}

/**
 * E20 / US-097: a business's payroll. Employees and their dated terms (FR-217); runs that draw every figure
 * from the TSS and ISR rule sets in force on the pay date and name them on each payslip (FR-209, FR-215);
 * finalising posts the run, and only when the run, its payslips and its postings agree (FR-216, AC-20.3).
 */
@Injectable()
export class PayrollService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly rules: RulesService,
  ) {}

  // -- Employees ----------------------------------------------------------------------------------

  async addEmployee(actor: User, spaceId: string, idempotencyKey: string, input: EmployeeInput): Promise<EmployeeView> {
    await this.business(actor.id, spaceId, 'ledger.post');
    const [replay] = await this.db.select().from(employees).where(and(eq(employees.spaceId, spaceId), eq(employees.idempotencyKey, idempotencyKey)));
    if (replay) return this.employeeView(replay);
    if (input.taxId && taxIdCheckDigitOk(input.taxId) === false) {
      throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'tax_id_check_digit', 'The cédula’s check digit does not agree; it is probably mistyped.', { kind: 'cedula' });
    }
    try {
      const id = await this.db.transaction(async (tx) => {
        const now = this.clock.now();
        const [row] = await tx
          .insert(employees)
          .values({ spaceId, name: input.name.trim(), taxId: input.taxId ?? null, startedOn: input.startedOn, actorUserId: actor.id, idempotencyKey, createdAt: now })
          .returning();
        await tx.insert(employeeTerms).values({ spaceId, employeeId: row!.id, effectiveFrom: input.startedOn, monthlySalaryMinor: BigInt(input.monthlySalaryMinor), frequency: input.frequency, actorUserId: actor.id, createdAt: now });
        return row!.id;
      });
      return this.employeeView(await this.employee(spaceId, id));
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      const [winner] = await this.db.select().from(employees).where(and(eq(employees.spaceId, spaceId), eq(employees.idempotencyKey, idempotencyKey)));
      return this.employeeView(winner!);
    }
  }

  /** FR-217: a raise or a new schedule, from its date — the old terms stay as they were. */
  async changeTerms(actor: User, spaceId: string, employeeId: string, input: { effectiveFrom: string; monthlySalaryMinor: string; frequency: PayFrequency }): Promise<EmployeeView> {
    await this.business(actor.id, spaceId, 'ledger.post');
    const e = await this.employee(spaceId, employeeId);
    if (e.endedOn) throw new AppError(HttpStatus.CONFLICT, 'employee_ended', 'This employee has left.');
    if (input.effectiveFrom < e.startedOn) throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'terms_before_start', 'New terms start on or after the employee started.');
    try {
      await this.db.insert(employeeTerms).values({ spaceId, employeeId, effectiveFrom: input.effectiveFrom, monthlySalaryMinor: BigInt(input.monthlySalaryMinor), frequency: input.frequency, actorUserId: actor.id, createdAt: this.clock.now() });
    } catch (err) {
      if (isUniqueViolation(err)) throw new AppError(HttpStatus.CONFLICT, 'terms_exist', 'Terms already start on that day; choose another day.');
      throw err;
    }
    return this.employeeView(e);
  }

  async endEmployee(actor: User, spaceId: string, employeeId: string, endedOn: string): Promise<EmployeeView> {
    await this.business(actor.id, spaceId, 'ledger.post');
    const e = await this.employee(spaceId, employeeId);
    if (e.endedOn) throw new AppError(HttpStatus.CONFLICT, 'employee_ended', 'This employee has left.');
    if (endedOn < e.startedOn) throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'validation_failed', 'An employee leaves on or after the day they started.');
    const [row] = await this.db.update(employees).set({ endedOn }).where(eq(employees.id, e.id)).returning();
    return this.employeeView(row!);
  }

  async employees(userId: string, spaceId: string): Promise<EmployeeView[]> {
    await this.business(userId, spaceId, 'ledger.read');
    const rows = await this.db.select().from(employees).where(eq(employees.spaceId, spaceId)).orderBy(asc(employees.name));
    return Promise.all(rows.map((r) => this.employeeView(r)));
  }

  // -- Runs ---------------------------------------------------------------------------------------

  async createRun(actor: User, spaceId: string, idempotencyKey: string, input: RunInput): Promise<PayrollRunView> {
    await this.business(actor.id, spaceId, 'ledger.post');
    const [replay] = await this.db.select().from(payrollRuns).where(and(eq(payrollRuns.spaceId, spaceId), eq(payrollRuns.idempotencyKey, idempotencyKey)));
    if (replay) return this.runView(replay);
    const part = input.frequency === 'monthly' ? 0 : (input.part ?? 0);
    if (input.frequency === 'twice_monthly' && part !== 1 && part !== 2) throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'validation_failed', 'A quincena run is part 1 or part 2.');
    if (input.frequency === 'monthly' && input.part !== undefined) throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'validation_failed', 'A monthly run has no part.');
    // FR-215 / AC-20.4: only from rule sets that may calculate on the pay date — a stale one is refused by name.
    const tss = await this.rules.forCalculation('tss_contributions', input.payDate);
    const isr = await this.rules.forCalculation('isr_salaried', input.payDate);
    const start = `${input.period}-01`;
    const end = lastDay(input.period);
    const staff = (await this.db.select().from(employees).where(eq(employees.spaceId, spaceId))).filter((e) => e.startedOn <= end && (e.endedOn === null || e.endedOn >= start));
    const terms = staff.length ? await this.db.select().from(employeeTerms).where(and(inArray(employeeTerms.employeeId, staff.map((e) => e.id)), lte(employeeTerms.effectiveFrom, input.payDate))) : [];
    const paid = staff.flatMap((e) => {
      const t = terms.filter((x) => x.employeeId === e.id).sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom))[0];
      return t && t.frequency === input.frequency ? [{ e, t, f: payrollFigures(tss.values, isr.values, t.monthlySalaryMinor, part as 0 | 1 | 2) }] : [];
    });
    if (paid.length === 0) throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'payroll_no_employees', 'No employee is paid on this schedule in this period.');
    const sum = (k: keyof (typeof paid)[number]['f']) => paid.reduce((s, p) => s + BigInt(p.f[k]), 0n);
    const gross = sum('grossMinor');
    const deducted = sum('sfsEmployeeMinor') + sum('afpEmployeeMinor') + sum('isrMinor');
    try {
      const id = await this.db.transaction(async (tx) => {
        const now = this.clock.now();
        const [run] = await tx
          .insert(payrollRuns)
          .values({
            spaceId,
            period: input.period,
            frequency: input.frequency,
            part,
            payDate: input.payDate,
            status: 'draft',
            tssRuleSetId: tss.id,
            isrRuleSetId: isr.id,
            grossMinor: gross,
            employeeDeductionsMinor: deducted,
            netMinor: gross - deducted,
            employerContributionsMinor: sum('sfsEmployerMinor') + sum('afpEmployerMinor'),
            actorUserId: actor.id,
            idempotencyKey,
            createdAt: now,
          })
          .returning();
        await tx.insert(payrollPayslips).values(
          paid.map(({ e, t, f }) => ({
            spaceId,
            runId: run!.id,
            employeeId: e.id,
            termsId: t.id,
            grossMinor: BigInt(f.grossMinor),
            sfsEmployeeMinor: BigInt(f.sfsEmployeeMinor),
            afpEmployeeMinor: BigInt(f.afpEmployeeMinor),
            isrMinor: BigInt(f.isrMinor),
            netMinor: BigInt(f.netMinor),
            sfsEmployerMinor: BigInt(f.sfsEmployerMinor),
            afpEmployerMinor: BigInt(f.afpEmployerMinor),
            tssRuleSetId: tss.id,
            isrRuleSetId: isr.id,
            createdAt: now,
          })),
        );
        return run!.id;
      });
      return this.runView(await this.run(spaceId, id));
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      const [winner] = await this.db.select().from(payrollRuns).where(and(eq(payrollRuns.spaceId, spaceId), eq(payrollRuns.idempotencyKey, idempotencyKey)));
      if (winner) return this.runView(winner);
      throw new AppError(HttpStatus.CONFLICT, 'payroll_run_exists', 'There is already a run for this period; discard its draft to run it again.', { period: input.period, part });
    }
  }

  /** A draft is worked again by discarding it; a finalised run is history. */
  async discard(actor: User, spaceId: string, runId: string): Promise<void> {
    await this.business(actor.id, spaceId, 'ledger.post');
    const run = await this.run(spaceId, runId);
    if (run.status === 'finalised') throw finalised();
    await this.db.transaction(async (tx) => {
      await tx.delete(payrollPayslips).where(eq(payrollPayslips.runId, run.id));
      await tx.delete(payrollRuns).where(eq(payrollRuns.id, run.id));
    });
  }

  /**
   * FR-216 / AC-20.3: a run is posted only if its totals are the sum of its payslips and its postings are the
   * same figures; otherwise it is refused and the difference is named. Wages and the employer's contributions
   * are expenses; the TSS (both shares), the ISR withheld and the net pay are owed until paid.
   */
  async finalise(actor: User, spaceId: string, runId: string): Promise<PayrollRunView> {
    const space = await this.business(actor.id, spaceId, 'ledger.post');
    const run = await this.run(spaceId, runId);
    if (run.status === 'finalised') return this.runView(run);
    const slips = await this.db.select().from(payrollPayslips).where(eq(payrollPayslips.runId, run.id));
    const sum = (f: (p: PayslipRow) => bigint) => slips.reduce((s, p) => s + f(p), 0n);
    const fromSlips = {
      grossMinor: sum((p) => p.grossMinor),
      employeeDeductionsMinor: sum((p) => p.sfsEmployeeMinor + p.afpEmployeeMinor + p.isrMinor),
      netMinor: sum((p) => p.netMinor),
      employerContributionsMinor: sum((p) => p.sfsEmployerMinor + p.afpEmployerMinor),
    };
    const differences = (Object.keys(fromSlips) as (keyof typeof fromSlips)[])
      .filter((k) => fromSlips[k] !== run[k])
      .map((k) => ({ figure: k, run: run[k].toString(), payslips: fromSlips[k].toString() }));
    if (differences.length > 0) {
      throw new AppError(HttpStatus.CONFLICT, 'payroll_mismatch', 'The run does not equal the sum of its payslips; it cannot be finalised.', { differences });
    }
    const chart = await this.db.select().from(accounts).where(eq(accounts.spaceId, spaceId));
    const account = (key: string) => {
      const a = chart.find((x) => x.templateKey === key);
      if (!a) throw new AppError(HttpStatus.CONFLICT, 'payroll_account_missing', 'This business is missing a payroll account.', { key });
      return a.id;
    };
    const tss = sum((p) => p.sfsEmployeeMinor + p.afpEmployeeMinor + p.sfsEmployerMinor + p.afpEmployerMinor);
    const isr = sum((p) => p.isrMinor);
    const lines = [
      { accountId: account('wages'), direction: 'debit' as const, amountMinor: run.grossMinor },
      { accountId: account('employer_contributions'), direction: 'debit' as const, amountMinor: run.employerContributionsMinor },
      { accountId: account('tss_payable'), direction: 'credit' as const, amountMinor: tss },
      { accountId: account('isr_withheld_payable'), direction: 'credit' as const, amountMinor: isr },
      { accountId: account('wages_payable'), direction: 'credit' as const, amountMinor: run.netMinor },
    ].filter((l) => l.amountMinor > 0n);
    // The postings are the same figures as the run: expense = gross + employer's part; owed = the same.
    const debits = lines.filter((l) => l.direction === 'debit').reduce((s, l) => s + l.amountMinor, 0n);
    const credits = lines.filter((l) => l.direction === 'credit').reduce((s, l) => s + l.amountMinor, 0n);
    if (debits !== credits || debits !== run.grossMinor + run.employerContributionsMinor) {
      throw new AppError(HttpStatus.CONFLICT, 'payroll_mismatch', 'The postings do not equal the run; it cannot be finalised.', {
        differences: [{ figure: 'postings', run: (run.grossMinor + run.employerContributionsMinor).toString(), payslips: debits.toString() }],
      });
    }
    try {
      await this.db.transaction(async (tx) => {
        const now = this.clock.now();
        const [entry] = await tx
          .insert(journalEntries)
          .values({
            spaceId,
            entryDate: run.payDate,
            description: `Nómina ${run.period}${run.part ? ` · quincena ${run.part}` : ''}`,
            currency: space.functionalCurrency,
            source: 'manual',
            idempotencyKey: `payroll:${run.id}`,
            requestHash: createHash('sha256').update(`payroll:${run.id}`).digest('hex'),
            actorUserId: actor.id,
            createdAt: now,
          })
          .returning({ id: journalEntries.id });
        await tx.insert(journalLines).values(lines.map((l, i) => ({ entryId: entry!.id, lineNo: i + 1, ...l })));
        await tx.update(payrollRuns).set({ status: 'finalised', entryId: entry!.id, finalisedAt: now }).where(eq(payrollRuns.id, run.id));
      });
    } catch (err) {
      throw dbRefusal(err) ?? err;
    }
    return this.runView(await this.run(spaceId, run.id));
  }

  async runs(userId: string, spaceId: string): Promise<PayrollRunView[]> {
    await this.business(userId, spaceId, 'ledger.read');
    const rows = await this.db.select().from(payrollRuns).where(eq(payrollRuns.spaceId, spaceId)).orderBy(desc(payrollRuns.period), desc(payrollRuns.part));
    return Promise.all(rows.map((r) => this.runView(r)));
  }

  async getRun(userId: string, spaceId: string, runId: string): Promise<PayrollRunView> {
    await this.business(userId, spaceId, 'ledger.read');
    return this.runView(await this.run(spaceId, runId));
  }

  // -- Views --------------------------------------------------------------------------------------

  private async runView(r: RunRow): Promise<PayrollRunView> {
    const slips = await this.db.select().from(payrollPayslips).where(eq(payrollPayslips.runId, r.id));
    const people = slips.length ? await this.db.select({ id: employees.id, name: employees.name }).from(employees).where(inArray(employees.id, slips.map((s) => s.employeeId))) : [];
    const setIds = [...new Set([r.tssRuleSetId, r.isrRuleSetId, ...slips.flatMap((s) => [s.tssRuleSetId, s.isrRuleSetId])])];
    const sets = await this.db.select({ id: ruleSets.id, version: ruleSets.version, title: ruleSets.title }).from(ruleSets).where(inArray(ruleSets.id, setIds));
    const ref = (id: string): RuleRef => {
      const s = sets.find((x) => x.id === id)!;
      return { id: s.id, version: s.version, title: s.title };
    };
    const signed = (await Promise.all([r.tssRuleSetId, r.isrRuleSetId].map((id) => this.rules.read(id).catch(() => null)))).every((v) => v !== null && v.unsignedFacts.length === 0);
    return {
      id: r.id,
      period: r.period,
      frequency: r.frequency,
      part: r.part,
      payDate: r.payDate,
      status: r.status,
      tss: ref(r.tssRuleSetId),
      isr: ref(r.isrRuleSetId),
      signed,
      grossMinor: r.grossMinor.toString(),
      employeeDeductionsMinor: r.employeeDeductionsMinor.toString(),
      netMinor: r.netMinor.toString(),
      employerContributionsMinor: r.employerContributionsMinor.toString(),
      employerCostMinor: (r.grossMinor + r.employerContributionsMinor).toString(),
      entryId: r.entryId,
      finalisedAt: r.finalisedAt?.toISOString() ?? null,
      payslips: slips
        .map((p) => ({
          id: p.id,
          employee: { id: p.employeeId, name: people.find((x) => x.id === p.employeeId)?.name ?? '' },
          termsId: p.termsId,
          grossMinor: p.grossMinor.toString(),
          sfsEmployeeMinor: p.sfsEmployeeMinor.toString(),
          afpEmployeeMinor: p.afpEmployeeMinor.toString(),
          isrMinor: p.isrMinor.toString(),
          netMinor: p.netMinor.toString(),
          sfsEmployerMinor: p.sfsEmployerMinor.toString(),
          afpEmployerMinor: p.afpEmployerMinor.toString(),
          employerCostMinor: (p.grossMinor + p.sfsEmployerMinor + p.afpEmployerMinor).toString(),
          tss: ref(p.tssRuleSetId),
          isr: ref(p.isrRuleSetId),
        }))
        .sort((a, b) => a.employee.name.localeCompare(b.employee.name)),
    };
  }

  private async employeeView(e: EmployeeRow): Promise<EmployeeView> {
    const terms = await this.db.select().from(employeeTerms).where(eq(employeeTerms.employeeId, e.id)).orderBy(desc(employeeTerms.effectiveFrom));
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santo_Domingo' }).format(this.clock.now());
    const view = (t: TermsRow): TermsView => ({ id: t.id, effectiveFrom: t.effectiveFrom, monthlySalaryMinor: t.monthlySalaryMinor.toString(), frequency: t.frequency });
    const current = terms.find((t) => t.effectiveFrom <= today);
    return { id: e.id, name: e.name, taxId: e.taxId, startedOn: e.startedOn, endedOn: e.endedOn, current: current ? view(current) : null, terms: terms.map(view) };
  }

  private async employee(spaceId: string, id: string): Promise<EmployeeRow> {
    const [row] = await this.db.select().from(employees).where(and(eq(employees.spaceId, spaceId), eq(employees.id, id)));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'employee_not_found', 'No such employee.');
    return row;
  }

  private async run(spaceId: string, id: string): Promise<RunRow> {
    const [row] = await this.db.select().from(payrollRuns).where(and(eq(payrollRuns.spaceId, spaceId), eq(payrollRuns.id, id)));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'payroll_run_not_found', 'No such payroll run.');
    return row;
  }

  private async business(userId: string, spaceId: string, action: 'ledger.post' | 'ledger.read') {
    const space = await this.spaces.requirePermission(userId, spaceId, action);
    if (space.kind !== 'business') throw new AppError(HttpStatus.BAD_REQUEST, 'business_only', 'Payroll is for a business.');
    return space;
  }
}

function lastDay(period: string): string {
  const [y, m] = period.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

function finalised(): AppError {
  return new AppError(HttpStatus.CONFLICT, 'payroll_run_finalised', 'A finalised payroll run is history.');
}
