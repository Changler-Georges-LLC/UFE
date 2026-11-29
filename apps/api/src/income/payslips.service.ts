import { type PayFrequency, suggestPayslipDeductions } from '@ufe/shared';
import { RulesService } from '../rules/rules.service';
import { createHash } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gte, inArray, lte } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import {
  accounts,
  DEDUCTION_TYPES,
  DeductionType,
  journalEntries,
  journalLines,
  Payslip,
  PayslipDeduction,
  payslipDeductions,
  payslips,
  User,
} from '../db/schema';
import { dbRefusal, isUniqueViolation } from '../ledger/ledger.service';
import { SpacesService } from '../spaces/spaces.service';

export interface PayslipInput {
  employer: string;
  payDate: string;
  grossMinor: string;
  deductions: { type: DeductionType; name: string; amountMinor: string }[];
  depositAccountId: string;
  /** Defaults to the "Sueldo" account of the chart — or "Regalía pascual" for a Christmas salary. */
  categoryAccountId?: string;
  /** Quick win: a salary (the default) or the Regalía pascual. */
  kind?: 'salary' | 'christmas_salary';
}

export interface DeductionSuggestion {
  frequency: PayFrequency;
  monthlyGrossMinor: string;
  deductions: { type: DeductionType; amountMinor: string }[];
  isrExempt: boolean;
  /** The rule sets the figures came from, and whether a professional has signed them. */
  ruleSets: { domain: string; id: string; version: number; title: string; signed: boolean }[];
}

export interface PayslipView {
  id: string;
  employer: string;
  payDate: string;
  reliability: Payslip['reliability'];
  kind: 'salary' | 'christmas_salary';
  categoryAccountId: string;
  depositAccountId: string;
  grossMinor: string;
  deductionsMinor: string;
  netMinor: string;
  deductions: { lineNo: number; type: DeductionType; name: string; amountMinor: string }[];
  entryId: string;
  /** Set once the payslip's entry has been reversed; a reversed payslip no longer counts. */
  reversalEntryId: string | null;
  createdAt: string;
}

export interface PayslipYear {
  year: number;
  payslips: PayslipView[];
  /** What the year's payslips add up to, reversed ones left out: the start of a tax view. */
  totals: {
    count: number;
    grossMinor: string;
    deductionsMinor: string;
    netMinor: string;
    byType: Record<DeductionType, string>;
    /** Quick win: the gross split — salary is the year's taxable pay; the Regalía is kept out of it. */
    salaryGrossMinor: string;
    christmasGrossMinor: string;
  };
}

/**
 * Quick win: the Regalía pascual a year's salary earns — a twelfth of the ordinary salary of the calendar
 * year (Código de Trabajo), due by the date the rule set names — from the salaries recorded so far.
 */
export interface ChristmasEstimate {
  year: number;
  /** Salary payslips recorded in the year, reversed ones left out. */
  earnedMinor: string;
  /** The twelfth of it: what the Regalía comes to on what is recorded. */
  estimateMinor: string;
  /** Regalía payslips already recorded in the year. */
  receivedMinor: string;
  payBy: string;
  /** How many minimum wages of it are free of ISR; null when the whole of it is. */
  isrExemptCapMinimumWages: number | null;
  ruleSet: { id: string; version: number; title: string; signed: boolean };
}

/** FR-039: each deduction type lands in its own expense account of the chart. */
const DEDUCTION_ACCOUNT: Record<DeductionType, string> = {
  income_tax: 'income_tax',
  health: 'health_contribution',
  pension: 'pension_contribution',
  other: 'other_deductions',
};

function payslipHash(input: PayslipInput): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        'payslip',
        input.employer,
        input.payDate,
        input.grossMinor,
        input.deductions.map((d) => [d.type, d.name, d.amountMinor]),
        input.depositAccountId,
        input.categoryAccountId ?? null,
      ]),
    )
    .digest('hex');
}

/**
 * US-017 / FR-037–FR-039. A salary recorded as the payslip shows it: gross, each deduction as a
 * named and typed line, and net worked out from them (AC-04.1). It posts one balanced entry —
 * net into the money account, each deduction to its expense account, gross to the income account —
 * so the tax and contributions that never reach the person's bank are still on the record.
 */
@Injectable()
export class PayslipsService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly rules: RulesService,
  ) {}

  /**
   * What a Dominican payslip usually takes off a salary — the employee's SFS and AFP and the ISR withheld —
   * from the rule sets in force on the pay date (E21). A suggestion for the form, never stored: the payslip
   * records what the document says. A rule set that may not calculate refuses, as any calculation does.
   */
  async suggest(userId: string, spaceId: string, input: { grossMinor: string; payDate: string; frequency: PayFrequency }): Promise<DeductionSuggestion> {
    await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const tss = await this.rules.forCalculation('tss_contributions', input.payDate);
    const isr = await this.rules.forCalculation('isr_salaried', input.payDate);
    const s = suggestPayslipDeductions(tss.values, isr.values, BigInt(input.grossMinor), input.frequency);
    const lines = (
      [
        { type: 'health', amountMinor: s.sfsMinor },
        { type: 'pension', amountMinor: s.afpMinor },
        { type: 'income_tax', amountMinor: s.isrMinor },
      ] as const
    ).filter((l) => l.amountMinor !== '0');
    return {
      frequency: input.frequency,
      monthlyGrossMinor: s.monthlyGrossMinor,
      deductions: lines.map((l) => ({ ...l })),
      // Below the exempt amount, no ISR is withheld: said, not just left out.
      isrExempt: s.isrMinor === '0',
      ruleSets: [tss, isr].map((r) => ({ domain: r.domain, id: r.id, version: r.version, title: r.title, signed: r.unsignedFacts.length === 0 })),
    };
  }

  async record(actor: User, spaceId: string, idempotencyKey: string, input: PayslipInput): Promise<PayslipView> {
    const space = await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    const hash = payslipHash(input);

    const [replay] = await this.db
      .select()
      .from(payslips)
      .where(and(eq(payslips.spaceId, spaceId), eq(payslips.idempotencyKey, idempotencyKey)));
    if (replay) return this.replayOrConflict(replay, hash);

    if (space.kind !== 'personal') {
      throw new AppError(HttpStatus.BAD_REQUEST, 'payslip_personal_only', 'A salary is recorded in your personal space.');
    }
    const gross = BigInt(input.grossMinor);
    const deducted = input.deductions.reduce((s, d) => s + BigInt(d.amountMinor), 0n);
    const net = gross - deducted;
    if (net <= 0n) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'deductions_exceed_gross', 'The deductions must leave something to receive.', {
        grossMinor: gross.toString(),
        deductionsMinor: deducted.toString(),
      });
    }

    const chart = await this.db.select().from(accounts).where(eq(accounts.spaceId, spaceId));
    const byKey = new Map(chart.filter((a) => a.templateKey).map((a) => [a.templateKey!, a]));
    const byId = new Map(chart.map((a) => [a.id, a]));

    const deposit = byId.get(input.depositAccountId);
    if (!deposit) throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_found', 'Unknown account for this space.');
    if (!deposit.moneyKind || deposit.moneyKind === 'credit_card') {
      throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_money', 'Net pay arrives in one of your money accounts.');
    }
    const category = input.categoryAccountId ? byId.get(input.categoryAccountId) : input.kind === 'christmas_salary' ? (byKey.get('christmas_salary') ?? byKey.get('salary')) : byKey.get('salary');
    if (!category) throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_found', 'Unknown account for this space.');
    if (category.type !== 'income') {
      throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_income', 'A salary is credited to an income account.');
    }
    for (const a of [deposit, category]) {
      if (a.isGroup || a.archivedAt) {
        throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_postable', 'This account cannot receive entries.', {
          accountId: a.id,
        });
      }
    }
    const deductionAccount = (type: DeductionType) => {
      const account = byKey.get(DEDUCTION_ACCOUNT[type]);
      if (!account) throw new Error(`space ${spaceId} has no ${DEDUCTION_ACCOUNT[type]} account`);
      return account.id;
    };

    try {
      const id = await this.db.transaction(async (tx) => {
        const [entry] = await tx
          .insert(journalEntries)
          .values({
            spaceId,
            entryDate: input.payDate,
            description: `Nómina · ${input.employer}`,
            currency: space.functionalCurrency,
            source: 'manual',
            idempotencyKey: `${idempotencyKey}:payslip`,
            requestHash: hash,
            actorUserId: actor.id,
            createdAt: this.clock.now(),
          })
          .returning({ id: journalEntries.id });
        // Dr money account (net) · Dr each deduction · Cr income (gross): debits equal credits by construction.
        await tx.insert(journalLines).values([
          { entryId: entry!.id, lineNo: 1, accountId: deposit.id, direction: 'debit' as const, amountMinor: net },
          ...input.deductions.map((d, i) => ({
            entryId: entry!.id,
            lineNo: i + 2,
            accountId: deductionAccount(d.type),
            direction: 'debit' as const,
            amountMinor: BigInt(d.amountMinor),
          })),
          {
            entryId: entry!.id,
            lineNo: input.deductions.length + 2,
            accountId: category.id,
            direction: 'credit' as const,
            amountMinor: gross,
          },
        ]);
        const [slip] = await tx
          .insert(payslips)
          .values({
            spaceId,
            employer: input.employer,
            payDate: input.payDate,
            reliability: 'received',
            kind: input.kind ?? 'salary',
            categoryAccountId: category.id,
            depositAccountId: deposit.id,
            grossMinor: gross,
            deductionsMinor: deducted,
            netMinor: net,
            entryId: entry!.id,
            actorUserId: actor.id,
            idempotencyKey,
            requestHash: hash,
            createdAt: this.clock.now(),
          })
          .returning({ id: payslips.id });
        if (input.deductions.length) {
          await tx.insert(payslipDeductions).values(
            input.deductions.map((d, i) => ({
              payslipId: slip!.id,
              lineNo: i + 1,
              type: d.type,
              name: d.name,
              amountMinor: BigInt(d.amountMinor),
            })),
          );
        }
        return slip!.id;
      });
      return (await this.views([id]))[0]!;
    } catch (err) {
      if (isUniqueViolation(err)) {
        const [winner] = await this.db
          .select()
          .from(payslips)
          .where(and(eq(payslips.spaceId, spaceId), eq(payslips.idempotencyKey, idempotencyKey)));
        if (winner) return this.replayOrConflict(winner, hash);
      }
      throw dbRefusal(err) ?? err;
    }
  }

  async get(userId: string, spaceId: string, payslipId: string): Promise<PayslipView> {
    await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const [row] = await this.db
      .select({ id: payslips.id })
      .from(payslips)
      .where(and(eq(payslips.id, payslipId), eq(payslips.spaceId, spaceId)));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'payslip_not_found', 'No payslip with this id in the space.');
    return (await this.views([row.id]))[0]!;
  }

  async year(userId: string, spaceId: string, year?: number): Promise<PayslipYear> {
    const space = await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const y = year ?? Number(new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone, year: 'numeric' }).format(this.clock.now()));
    const rows = await this.db
      .select({ id: payslips.id })
      .from(payslips)
      .where(and(eq(payslips.spaceId, spaceId), gte(payslips.payDate, `${y}-01-01`), lte(payslips.payDate, `${y}-12-31`)))
      .orderBy(desc(payslips.payDate), desc(payslips.createdAt));
    const list = await this.views(rows.map((r) => r.id));

    const byType = Object.fromEntries(DEDUCTION_TYPES.map((t) => [t, 0n])) as Record<DeductionType, bigint>;
    let gross = 0n;
    let deducted = 0n;
    let net = 0n;
    let count = 0;
    let christmas = 0n;
    for (const p of list) {
      if (p.reversalEntryId) continue;
      count++;
      gross += BigInt(p.grossMinor);
      if (p.kind === 'christmas_salary') christmas += BigInt(p.grossMinor);
      deducted += BigInt(p.deductionsMinor);
      net += BigInt(p.netMinor);
      for (const d of p.deductions) byType[d.type] += BigInt(d.amountMinor);
    }
    return {
      year: y,
      payslips: list,
      totals: {
        count,
        grossMinor: gross.toString(),
        deductionsMinor: deducted.toString(),
        netMinor: net.toString(),
        byType: Object.fromEntries(DEDUCTION_TYPES.map((t) => [t, byType[t].toString()])) as Record<DeductionType, string>,
        salaryGrossMinor: (gross - christmas).toString(),
        christmasGrossMinor: christmas.toString(),
      },
    };
  }

  /** Quick win: the year's Regalía, from the salaries recorded and the Christmas-salary rule set. */
  async christmas(userId: string, spaceId: string, year: number): Promise<ChristmasEstimate> {
    const y = await this.year(userId, spaceId, year);
    const set = await this.rules.forCalculation('christmas_salary', `${year}-12-01`);
    const [num, den] = String(set.values.fractionOfYear).split('/').map((n) => BigInt(n)) as [bigint, bigint];
    const earned = BigInt(y.totals.salaryGrossMinor);
    const cap = set.values.isrExemptCapMinimumWages;
    return {
      year,
      earnedMinor: earned.toString(),
      // Half up to the centavo.
      estimateMinor: ((earned * num * 2n + den) / (den * 2n)).toString(),
      receivedMinor: y.totals.christmasGrossMinor,
      payBy: `${year}-${String(set.values.payBy)}`,
      isrExemptCapMinimumWages: cap === null || cap === undefined ? null : Number(cap),
      ruleSet: { id: set.id, version: set.version, title: set.title, signed: set.unsignedFacts.length === 0 },
    };
  }

  private async replayOrConflict(existing: Payslip, hash: string): Promise<PayslipView> {
    if (existing.requestHash !== hash) {
      throw new AppError(HttpStatus.CONFLICT, 'idempotency_key_reused', 'This idempotency key was already used for a different payslip.');
    }
    return (await this.views([existing.id]))[0]!;
  }

  /** Keeps the order of `ids`. */
  private async views(ids: string[]): Promise<PayslipView[]> {
    if (ids.length === 0) return [];
    const rows = await this.db.select().from(payslips).where(inArray(payslips.id, ids));
    const lines = await this.db
      .select()
      .from(payslipDeductions)
      .where(inArray(payslipDeductions.payslipId, ids))
      .orderBy(asc(payslipDeductions.lineNo));
    const reversals = await this.db
      .select({ id: journalEntries.id, reverses: journalEntries.reversesEntryId })
      .from(journalEntries)
      .where(inArray(journalEntries.reversesEntryId, rows.map((r) => r.entryId)));
    const reversedBy = new Map(reversals.map((r) => [r.reverses!, r.id]));
    const linesBy = new Map<string, PayslipDeduction[]>();
    for (const l of lines) linesBy.set(l.payslipId, [...(linesBy.get(l.payslipId) ?? []), l]);
    const byId = new Map(rows.map((p) => [p.id, p]));
    return ids.map((id) => {
      const p = byId.get(id)!;
      return {
        id: p.id,
        employer: p.employer,
        payDate: p.payDate,
        reliability: p.reliability,
        kind: p.kind,
        categoryAccountId: p.categoryAccountId,
        depositAccountId: p.depositAccountId,
        grossMinor: p.grossMinor.toString(),
        deductionsMinor: p.deductionsMinor.toString(),
        netMinor: p.netMinor.toString(),
        deductions: (linesBy.get(p.id) ?? []).map((l) => ({
          lineNo: l.lineNo,
          type: l.type,
          name: l.name,
          amountMinor: l.amountMinor.toString(),
        })),
        entryId: p.entryId,
        reversalEntryId: reversedBy.get(p.entryId) ?? null,
        createdAt: p.createdAt.toISOString(),
      };
    });
  }
}
