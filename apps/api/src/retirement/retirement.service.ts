import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { type GapAnswer, nextPeriod, type RetirementSource } from '@ufe/shared';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { retirementBalances, retirementContributions, retirementGapAnswers } from '../db/schema';
import { SpacesService } from '../spaces/spaces.service';

const TZ = 'America/Santo_Domingo';

export interface ContributionView {
  id: string;
  period: string;
  employer: string;
  currency: string;
  amountMinor: string;
  salaryMinor: string | null;
  /** FR-261: where this came from — the person, or a statement (and its date). */
  source: RetirementSource;
  statementOn: string | null;
}

export interface BalanceView {
  id: string;
  fund: string;
  asOf: string;
  currency: string;
  balanceMinor: string;
  source: RetirementSource;
  statementOn: string | null;
}

/**
 * FR-262, AC-25.6: a run of months with no contribution recorded, put as a question naming the months —
 * never as a conclusion. The person's answers are theirs and are shown as such.
 */
export interface GapQuestion {
  kind: 'question';
  from: string;
  to: string;
  months: number;
  answers: { period: string; answer: GapAnswer; note: string | null }[];
  /** Every month in it has an answer from the person. Still a question they answered, not a finding. */
  answered: boolean;
}

export interface Projection {
  /** FR-263, AC-25.5: every assumption, in the same units as the figure. */
  assumptions: { startBalanceMinor: string; balanceAsOf: string | null; monthlyContributionMinor: string; annualReturnBp: number; years: number; currency: string };
  /** An estimate of what the fund would hold — never an entitlement, never a pension amount. */
  estimatedBalanceMinor: string;
  contributedMinor: string;
  label: 'estimated';
}

/**
 * E25 / US-115 / FR-261–FR-263: what was contributed and what the fund holds, each with its source;
 * the months with nothing recorded, asked about; and, on stated assumptions, an estimate.
 */
@Injectable()
export class RetirementService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
  ) {}

  async overview(userId: string, spaceId: string): Promise<{ contributions: ContributionView[]; balances: BalanceView[]; gaps: GapQuestion[] }> {
    await this.personal(userId, spaceId, 'ledger.read');
    const contributions = await this.contributions(spaceId);
    const balances = (await this.db.select().from(retirementBalances).where(eq(retirementBalances.spaceId, spaceId)).orderBy(desc(retirementBalances.asOf), desc(retirementBalances.createdAt))).map((b) => ({
      id: b.id,
      fund: b.fund,
      asOf: b.asOf,
      currency: b.currency,
      balanceMinor: b.balanceMinor.toString(),
      source: b.source,
      statementOn: b.statementOn,
    }));
    return { contributions, balances, gaps: await this.gaps(spaceId, contributions) };
  }

  async addContribution(userId: string, spaceId: string, input: { period: string; employer: string; currency: string; amountMinor: string; salaryMinor: string | null; source: RetirementSource; statementOn: string | null }): Promise<ContributionView[]> {
    await this.personal(userId, spaceId, 'ledger.post');
    if (input.period > this.month()) throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'period_future', 'That month has not happened yet.');
    this.sourced(input.source, input.statementOn);
    await this.db.insert(retirementContributions).values({
      spaceId,
      period: input.period,
      employer: input.employer.trim(),
      currency: input.currency,
      amountMinor: BigInt(input.amountMinor),
      salaryMinor: input.salaryMinor === null ? null : BigInt(input.salaryMinor),
      source: input.source,
      statementOn: input.source === 'statement' ? input.statementOn : null,
      recordedBy: userId,
      createdAt: this.clock.now(),
    });
    return this.contributions(spaceId);
  }

  async removeContribution(userId: string, spaceId: string, id: string): Promise<void> {
    await this.personal(userId, spaceId, 'ledger.post');
    const gone = await this.db.delete(retirementContributions).where(and(eq(retirementContributions.id, id), eq(retirementContributions.spaceId, spaceId))).returning({ id: retirementContributions.id });
    if (!gone.length) throw new AppError(HttpStatus.NOT_FOUND, 'contribution_not_found', 'No such contribution.');
  }

  async addBalance(userId: string, spaceId: string, input: { fund: string; asOf: string; currency: string; balanceMinor: string; source: RetirementSource; statementOn: string | null }): Promise<void> {
    await this.personal(userId, spaceId, 'ledger.post');
    if (input.asOf > this.today()) throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'date_future', 'That date is after today.');
    this.sourced(input.source, input.statementOn);
    await this.db.insert(retirementBalances).values({
      spaceId,
      fund: input.fund.trim(),
      asOf: input.asOf,
      currency: input.currency,
      balanceMinor: BigInt(input.balanceMinor),
      source: input.source,
      statementOn: input.source === 'statement' ? input.statementOn : null,
      recordedBy: userId,
      createdAt: this.clock.now(),
    });
  }

  async removeBalance(userId: string, spaceId: string, id: string): Promise<void> {
    await this.personal(userId, spaceId, 'ledger.post');
    const gone = await this.db.delete(retirementBalances).where(and(eq(retirementBalances.id, id), eq(retirementBalances.spaceId, spaceId))).returning({ id: retirementBalances.id });
    if (!gone.length) throw new AppError(HttpStatus.NOT_FOUND, 'balance_not_found', 'No such balance.');
  }

  /** FR-262: the person answers the question for the gap months in a range; months with contributions are left alone. */
  async answer(userId: string, spaceId: string, input: { from: string; to: string; answer: GapAnswer; note: string | null }): Promise<GapQuestion[]> {
    await this.personal(userId, spaceId, 'ledger.post');
    if (input.to < input.from) throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'period_order', 'A range ends on or after it starts.');
    const contributions = await this.contributions(spaceId);
    const months = (await this.gaps(spaceId, contributions)).flatMap((g) => this.periods(g.from, g.to)).filter((p) => p >= input.from && p <= input.to);
    if (months.length === 0) throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'no_gap', 'There is no missing month in that range.');
    const now = this.clock.now();
    for (const period of months) {
      await this.db
        .insert(retirementGapAnswers)
        .values({ spaceId, period, answer: input.answer, note: input.note?.trim() || null, answeredBy: userId, answeredAt: now })
        .onConflictDoUpdate({ target: [retirementGapAnswers.spaceId, retirementGapAnswers.period], set: { answer: input.answer, note: input.note?.trim() || null, answeredBy: userId, answeredAt: now } });
    }
    return this.gaps(spaceId, contributions);
  }

  /**
   * FR-263, AC-25.5: what the fund might hold after `years`, on the assumptions given — or, where none is
   * given, the latest balance and the average of the last twelve months' contributions. Compounded monthly
   * in whole cents, rounded half up each month: exact, repeatable, and plainly an estimate.
   */
  async project(userId: string, spaceId: string, input: { annualReturnBp: number; years: number; monthlyContributionMinor: string | null }): Promise<Projection> {
    await this.personal(userId, spaceId, 'ledger.read');
    const [latest] = await this.db.select().from(retirementBalances).where(eq(retirementBalances.spaceId, spaceId)).orderBy(desc(retirementBalances.asOf), desc(retirementBalances.createdAt)).limit(1);
    const start = latest?.balanceMinor ?? 0n;
    const monthly = input.monthlyContributionMinor !== null ? BigInt(input.monthlyContributionMinor) : await this.averageMonthly(spaceId);
    let balance = start;
    const bp = BigInt(input.annualReturnBp);
    for (let i = 0; i < input.years * 12; i++) {
      // balance × bp / 120 000, half up (everything here is non-negative).
      balance += (balance * bp * 2n + 120_000n) / 240_000n;
      balance += monthly;
    }
    return {
      assumptions: { startBalanceMinor: start.toString(), balanceAsOf: latest?.asOf ?? null, monthlyContributionMinor: monthly.toString(), annualReturnBp: input.annualReturnBp, years: input.years, currency: latest?.currency ?? 'DOP' },
      estimatedBalanceMinor: balance.toString(),
      contributedMinor: (monthly * BigInt(input.years * 12)).toString(),
      label: 'estimated',
    };
  }

  // ---------------------------------------------------------------------------------------------

  private async contributions(spaceId: string): Promise<ContributionView[]> {
    return (await this.db.select().from(retirementContributions).where(eq(retirementContributions.spaceId, spaceId)).orderBy(desc(retirementContributions.period), asc(retirementContributions.employer))).map((c) => ({
      id: c.id,
      period: c.period,
      employer: c.employer,
      currency: c.currency,
      amountMinor: c.amountMinor.toString(),
      salaryMinor: c.salaryMinor?.toString() ?? null,
      source: c.source,
      statementOn: c.statementOn,
    }));
  }

  /** Months from the first one recorded through last month with nothing recorded, grouped into runs. */
  private async gaps(spaceId: string, contributions: ContributionView[]): Promise<GapQuestion[]> {
    if (contributions.length === 0) return [];
    const covered = new Set(contributions.map((c) => c.period));
    const first = [...covered].sort()[0]!;
    const lastComplete = this.previous(this.month());
    const missing = first <= lastComplete ? this.periods(first, lastComplete).filter((p) => !covered.has(p)) : [];
    if (missing.length === 0) return [];
    const answers = await this.db.select().from(retirementGapAnswers).where(and(eq(retirementGapAnswers.spaceId, spaceId), inArray(retirementGapAnswers.period, missing)));
    const runs: string[][] = [];
    for (const p of missing) {
      const run = runs.at(-1);
      if (run && nextPeriod(run.at(-1)!) === p) run.push(p);
      else runs.push([p]);
    }
    return runs.map((run) => {
      const mine = answers.filter((a) => run.includes(a.period)).sort((a, b) => a.period.localeCompare(b.period));
      return { kind: 'question', from: run[0]!, to: run.at(-1)!, months: run.length, answers: mine.map((a) => ({ period: a.period, answer: a.answer, note: a.note })), answered: mine.length === run.length };
    });
  }

  /** The average of the last twelve complete months — months with nothing recorded count as nothing. */
  private async averageMonthly(spaceId: string): Promise<bigint> {
    const last = this.previous(this.month());
    let from = last;
    for (let i = 0; i < 11; i++) from = this.previous(from);
    const rows = await this.contributions(spaceId);
    const total = rows.filter((c) => c.period >= from && c.period <= last).reduce((s, c) => s + BigInt(c.amountMinor), 0n);
    return (total * 2n + 12n) / 24n;
  }

  private periods(from: string, to: string): string[] {
    const out: string[] = [];
    for (let p = from; p <= to; p = nextPeriod(p)) out.push(p);
    return out;
  }

  private previous(p: string): string {
    const [y, m] = p.split('-').map(Number) as [number, number];
    return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
  }

  private sourced(source: RetirementSource, statementOn: string | null): void {
    if (source === 'statement' && !statementOn) throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'statement_date_required', 'Say the date of the statement it came from.');
    if (statementOn && statementOn > this.today()) throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'date_future', 'That date is after today.');
  }

  private async personal(userId: string, spaceId: string, action: 'ledger.read' | 'ledger.post'): Promise<void> {
    const space = await this.spaces.requirePermission(userId, spaceId, action);
    if (space.kind !== 'personal') throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'personal_space_only', 'Contributions are kept in your personal space.');
  }

  private today(): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(this.clock.now());
  }

  private month(): string {
    return this.today().slice(0, 7);
  }
}
