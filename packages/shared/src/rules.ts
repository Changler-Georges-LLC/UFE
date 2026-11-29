/**
 * E21: rule sets. A rule set is one domain's published figures (rates, caps, scales) for a span of
 * dates, each figure cited by at least one source row. Calculations read rule sets; they never carry
 * a rate of their own.
 */

export const RULE_DOMAINS = ['isr_salaried', 'tss_contributions', 'christmas_salary', 'itbis', 'tax_applicability', 'tax_deadlines', 'ecf_contingency'] as const;
export type RuleDomain = (typeof RULE_DOMAINS)[number];

/**
 * The figures each domain must hold, every one a cited fact (AC-21.5).
 * Rates are basis points (1 % = 100); money is DOP minor units as a string.
 */
export const RULE_DOMAIN_KEYS: Record<RuleDomain, readonly string[]> = {
  isr_salaried: ['exemptAnnualMinor', 'brackets', 'monthlyMethod'],
  tss_contributions: ['sfsEmployeeBp', 'sfsEmployerBp', 'afpEmployeeBp', 'afpEmployerBp', 'contributionMinimumWageMinor', 'sfsCapMultiple', 'afpCapMultiple'],
  christmas_salary: ['fractionOfYear', 'payBy', 'isrExemptCapMinimumWages'],
  itbis: ['generalRateBp', 'reducedRateBp'],
  // E16: one row per category a taxpayer can state, and one per ITBIS election — what each means.
  // E17: the statutory day each obligation is due, and what happens when it is not a working day.
  tax_deadlines: ['ir3DueDay', 'formats606607DueDay', 'it1DueDay', 'ir1DueOn', 'ir2DaysAfterClose', 'nonWorkingDay'],
  // E19 / FR-202: whether an e-CF may be issued in contingency when the authority cannot be reached, and
  // for which types. No set is published until the rule is read from its source; without one, it may not.
  ecf_contingency: ['permitted', 'types'],
  tax_applicability: ['individualOrdinary', 'companyOrdinary', 'individualRst', 'companyRst', 'itbisRegistered', 'itbisNotRegistered'],
};

export interface IsrBracket {
  /** Annual taxable income above which this bracket applies, in minor units. */
  overMinor: string;
  rateBp: number;
  /** Tax already due for everything below `overMinor`. */
  baseMinor: string;
}

/** The status a rule set is in. Only an active one can produce a new calculation. */
export const RULE_SET_STATUSES = ['draft', 'active', 'superseded', 'withdrawn'] as const;
export type RuleSetStatus = (typeof RULE_SET_STATUSES)[number];

/** FR-221: how sure the cited fact is, by where it was read. */
export const SOURCE_CONFIDENCES = ['official', 'secondary', 'unverified'] as const;
export type SourceConfidence = (typeof SOURCE_CONFIDENCES)[number];

/**
 * What a rule set can be used for today:
 * - `current`: active and within its review date, so it may calculate;
 * - `review_due`: active but past its review date (FR-220), so it refuses new calculations and its figures show stale;
 * - `superseded`: replaced by a correction (FR-225), so it replays old figures only;
 * - `withdrawn`: permanently out (FR-226);
 * - `draft`: not yet in force.
 */
export const RULE_STANDINGS = ['draft', 'current', 'review_due', 'superseded', 'withdrawn'] as const;
export type RuleStanding = (typeof RULE_STANDINGS)[number];

export function ruleStanding(set: { status: RuleSetStatus; reviewDueOn: string }, today: string): RuleStanding {
  if (set.status !== 'active') return set.status;
  return today > set.reviewDueOn ? 'review_due' : 'current';
}

/** Whether a rule set's span of dates covers a day. */
export function ruleCovers(set: { effectiveFrom: string; effectiveTo: string | null }, day: string): boolean {
  return set.effectiveFrom <= day && (set.effectiveTo === null || day <= set.effectiveTo);
}

/** AC-21.5: the domain's figures that no source row cites yet. Empty means the set may be activated. */
export function uncitedKeys(domain: RuleDomain, values: Record<string, unknown>, citedKeys: readonly string[]): string[] {
  const cited = new Set(citedKeys);
  const required = new Set([...RULE_DOMAIN_KEYS[domain], ...Object.keys(values)]);
  return [...required].filter((k) => !cited.has(k));
}

// ---- US-103: figures drawn from a rule set, and how they are recomputed ----------------------------

/** The domains that produce a figure from an amount. A Christmas-salary figure comes with payroll (E20). */
export const CALCULABLE_DOMAINS = ['itbis', 'tss_contributions', 'isr_salaried'] as const;
export type CalculableDomain = (typeof CALCULABLE_DOMAINS)[number];

export interface RuleFigureInputs {
  /**
   * DOP minor units: the taxable amount for ITBIS; the gross monthly salary for TSS; the monthly
   * salary after the employee's TSS contributions for ISR (the rule set's `annualise_after_tss`).
   */
  amountMinor: string;
  /** ITBIS only: which of the two rates applies. */
  rate?: 'general' | 'reduced';
}

/** Each domain's figure, every value in DOP minor units. The first key is the headline figure. */
export const RULE_RESULT_KEYS: Record<CalculableDomain, readonly string[]> = {
  itbis: ['taxMinor'],
  tss_contributions: ['employeeTotalMinor', 'sfsEmployeeMinor', 'afpEmployeeMinor', 'sfsEmployerMinor', 'afpEmployerMinor'],
  isr_salaried: ['monthlyTaxMinor', 'annualTaxMinor'],
};

/** Half-up rounding of n × bp / 10 000, for amounts that are never negative. */
function bpOf(n: bigint, bp: number | bigint): bigint {
  return (n * BigInt(bp) * 2n + 10000n) / 20000n;
}

function minOf(a: bigint, b: bigint): bigint {
  return a < b ? a : b;
}

/**
 * The one place a compliance figure is computed: from a rule set's values and the person's inputs.
 * The same values and inputs give the same figure, so replaying a past one reproduces it exactly
 * (AC-21.3), and correcting one is recomputing it under the corrected set (AC-21.2).
 */
export function calculateRule(domain: CalculableDomain, values: Record<string, unknown>, inputs: RuleFigureInputs): Record<string, string> {
  const amount = BigInt(inputs.amountMinor);
  if (amount < 0n) throw new RangeError('amountMinor is never negative');
  const n = (k: string) => Number(values[k]);
  const big = (k: string) => BigInt(String(values[k]));
  switch (domain) {
    case 'itbis': {
      const bp = inputs.rate === 'reduced' ? n('reducedRateBp') : n('generalRateBp');
      return { taxMinor: bpOf(amount, bp).toString() };
    }
    case 'tss_contributions': {
      const wage = big('contributionMinimumWageMinor');
      const sfsBase = minOf(amount, wage * BigInt(n('sfsCapMultiple')));
      const afpBase = minOf(amount, wage * BigInt(n('afpCapMultiple')));
      const sfsEmployee = bpOf(sfsBase, n('sfsEmployeeBp'));
      const afpEmployee = bpOf(afpBase, n('afpEmployeeBp'));
      return {
        employeeTotalMinor: (sfsEmployee + afpEmployee).toString(),
        sfsEmployeeMinor: sfsEmployee.toString(),
        afpEmployeeMinor: afpEmployee.toString(),
        sfsEmployerMinor: bpOf(sfsBase, n('sfsEmployerBp')).toString(),
        afpEmployerMinor: bpOf(afpBase, n('afpEmployerBp')).toString(),
      };
    }
    case 'isr_salaried': {
      const annual = amount * 12n;
      const brackets = (values.brackets as IsrBracket[]).map((b) => ({ over: BigInt(b.overMinor), rateBp: b.rateBp, base: BigInt(b.baseMinor) }));
      const bracket = brackets.filter((b) => annual > b.over).at(-1);
      // Exact to the hundredth of a centavo before rounding, so the monthly figure does not round twice.
      const annualTimes10k = bracket ? bracket.base * 10000n + (annual - bracket.over) * BigInt(bracket.rateBp) : 0n;
      const annualTax = (annualTimes10k * 2n + 10000n) / 20000n;
      const monthlyTax = (annualTimes10k * 2n + 120000n) / 240000n;
      return { monthlyTaxMinor: monthlyTax.toString(), annualTaxMinor: annualTax.toString() };
    }
  }
}

/** FR-222: what a correction changed, key by key (new − old), in minor units. */
export function figureDifference(before: Record<string, string>, after: Record<string, string>): Record<string, string> {
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  return Object.fromEntries(keys.map((k) => [k, (BigInt(after[k] ?? '0') - BigInt(before[k] ?? '0')).toString()]));
}

/**
 * How a posted figure stands today:
 * - `current`: from a rule set in force and within its review date;
 * - `stale`: its rule set is past its review date (AC-21.1);
 * - `contained`: its rule set is suspended while a defect is handled (FR-223) — read-only until corrected;
 * - `corrected`: a recomputation replaced it (FR-222); it stays, with the difference shown;
 * - `historical`: its rule set was superseded or withdrawn without a defect — it stands as it was (FR-225).
 */
export const FIGURE_STANDINGS = ['current', 'stale', 'contained', 'corrected', 'historical'] as const;
export type FigureStanding = (typeof FIGURE_STANDINGS)[number];

/**
 * FR-224: the remediation protocol, in order. Containment is immediate on opening; then the clock
 * runs — assessed within 24 hours, affected people told within 48, corrected within 5 days.
 */
export const INCIDENT_STEPS = ['contained', 'assessed', 'notified', 'corrected', 'reviewed'] as const;
export type IncidentStep = (typeof INCIDENT_STEPS)[number];
export const INCIDENT_DEADLINE_HOURS = { assessed: 24, notified: 48, corrected: 120 } as const;

// ---- ITBIS on a sale or a bill line ---------------------------------------------------------------

/**
 * Quick win: how ITBIS applies to a sale or bill line. `general` and `reduced` take their rate from the
 * ITBIS rule set in force on the document's date; `exempt` goods and services carry none; `zero` is
 * a 0 % sale (exports) — no tax, but it still counts as taxed in the DGII reports.
 */
export const ITBIS_TREATMENTS = ['general', 'reduced', 'exempt', 'zero'] as const;
export type ItbisTreatment = (typeof ITBIS_TREATMENTS)[number];

/** The rate a treatment takes from the rule set's values, in basis points; null when it carries none. */
export function itbisRateBp(treatment: ItbisTreatment, values: Record<string, unknown>): number | null {
  if (treatment === 'general') return Number(values.generalRateBp);
  if (treatment === 'reduced') return Number(values.reducedRateBp);
  return null;
}

/** The ITBIS on a line's net amount, rounded half-up to the centavo. */
export function itbisOn(netMinor: bigint, rateBp: number | null): bigint {
  return rateBp === null ? 0n : (netMinor * BigInt(rateBp) * 2n + 10000n) / 20000n;
}

// ---- What a salaried payslip usually takes off ----------------------------------------------------

/** How often the salary is paid: once a month, or by quincena (twice a month, each half the month). */
export const PAY_FREQUENCIES = ['monthly', 'twice_monthly'] as const;
export type PayFrequency = (typeof PAY_FREQUENCIES)[number];

export interface PayslipSuggestion {
  /** The month's salary the figures are worked out on. */
  monthlyGrossMinor: string;
  /** The employee's SFS and AFP, and the ISR withheld — for this payslip. */
  sfsMinor: string;
  afpMinor: string;
  isrMinor: string;
}

/**
 * The employee's SFS and AFP (TSS rule set, within their caps) and the ISR withheld (on the month's
 * salary less SFS and AFP, annualised on the scale): worked out on the month, then halved for a quincena.
 * The employer's part is not on the payslip and is left out.
 */
export function suggestPayslipDeductions(
  tss: Record<string, unknown>,
  isr: Record<string, unknown>,
  grossMinor: bigint,
  frequency: PayFrequency,
): PayslipSuggestion {
  const monthly = frequency === 'monthly' ? grossMinor : grossMinor * 2n;
  const t = calculateRule('tss_contributions', tss, { amountMinor: monthly.toString() });
  const sfs = BigInt(t.sfsEmployeeMinor!);
  const afp = BigInt(t.afpEmployeeMinor!);
  const taxable = monthly - sfs - afp;
  const tax = BigInt(calculateRule('isr_salaried', isr, { amountMinor: (taxable > 0n ? taxable : 0n).toString() }).monthlyTaxMinor!);
  // A quincena carries half of each, rounded half up to the centavo.
  const share = (x: bigint) => (frequency === 'monthly' ? x : (x + 1n) / 2n);
  return { monthlyGrossMinor: monthly.toString(), sfsMinor: share(sfs).toString(), afpMinor: share(afp).toString(), isrMinor: share(tax).toString() };
}

// ---- E20: one employee's payslip in a payroll run -------------------------------------------------

export interface PayrollFigures {
  grossMinor: string;
  sfsEmployeeMinor: string;
  afpEmployeeMinor: string;
  isrMinor: string;
  netMinor: string;
  sfsEmployerMinor: string;
  afpEmployerMinor: string;
  /** What the employee costs the employer: gross plus the employer's contributions (US-099). */
  employerCostMinor: string;
}

/**
 * E20 / FR-209, FR-215: an employee's pay for a period, drawn only from the TSS and ISR rule sets. Worked out
 * on the month; a quincena takes half of each figure (part 1, rounded half up) and the rest (part 2), so the
 * two halves always add up to the month exactly.
 */
export function payrollFigures(tss: Record<string, unknown>, isr: Record<string, unknown>, monthlySalaryMinor: bigint, part: 0 | 1 | 2): PayrollFigures {
  const t = calculateRule('tss_contributions', tss, { amountMinor: monthlySalaryMinor.toString() });
  const sfsE = BigInt(t.sfsEmployeeMinor!);
  const afpE = BigInt(t.afpEmployeeMinor!);
  const taxable = monthlySalaryMinor - sfsE - afpE;
  const tax = BigInt(calculateRule('isr_salaried', isr, { amountMinor: (taxable > 0n ? taxable : 0n).toString() }).monthlyTaxMinor!);
  const month = { gross: monthlySalaryMinor, sfsE, afpE, isr: tax, sfsEr: BigInt(t.sfsEmployerMinor!), afpEr: BigInt(t.afpEmployerMinor!) };
  const piece = (x: bigint) => (part === 0 ? x : part === 1 ? (x + 1n) / 2n : x - (x + 1n) / 2n);
  const gross = piece(month.gross);
  const sfs = piece(month.sfsE);
  const afp = piece(month.afpE);
  const isrPart = piece(month.isr);
  const sfsEr = piece(month.sfsEr);
  const afpEr = piece(month.afpEr);
  return {
    grossMinor: gross.toString(),
    sfsEmployeeMinor: sfs.toString(),
    afpEmployeeMinor: afp.toString(),
    isrMinor: isrPart.toString(),
    netMinor: (gross - sfs - afp - isrPart).toString(),
    sfsEmployerMinor: sfsEr.toString(),
    afpEmployerMinor: afpEr.toString(),
    employerCostMinor: (gross + sfsEr + afpEr).toString(),
  };
}
