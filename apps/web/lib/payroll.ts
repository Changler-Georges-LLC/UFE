import type { PayFrequency } from '@ufe/shared';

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
  current: TermsView | null;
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
  grossMinor: string;
  sfsEmployeeMinor: string;
  afpEmployeeMinor: string;
  isrMinor: string;
  netMinor: string;
  sfsEmployerMinor: string;
  afpEmployerMinor: string;
  employerCostMinor: string;
  tss: RuleRef;
  isr: RuleRef;
}

/** E20 / US-097: a payroll run as GET /v1/spaces/:id/payroll-runs gives it. */
export interface PayrollRunView {
  id: string;
  period: string;
  frequency: PayFrequency;
  part: number;
  payDate: string;
  status: 'draft' | 'finalised';
  tss: RuleRef;
  isr: RuleRef;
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

export interface RuleState extends RuleRef {
  standing: string;
  signed: boolean;
}

export interface Figures {
  grossMinor: string;
  sfsEmployeeMinor: string;
  afpEmployeeMinor: string;
  isrMinor: string;
  netMinor: string;
  sfsEmployerMinor: string;
  afpEmployerMinor: string;
  employerCostMinor: string;
}

/** E20 / US-098: one payslip, the versions that produced it, and the ones that apply today. */
export interface PayslipDetail {
  id: string;
  employee: { id: string; name: string; taxId: string | null };
  run: { id: string; period: string; part: number; payDate: string; status: 'draft' | 'finalised' };
  monthlySalaryMinor: string;
  figures: Figures;
  paid: { tss: RuleState; isr: RuleState };
  today:
    | { status: 'same' }
    | { status: 'changed'; tss: RuleState; isr: RuleState; figures: Figures; difference: Record<string, string> }
    | { status: 'unavailable'; code: string; details: Record<string, unknown> };
  recomputations: { id: string; tss: RuleRef; isr: RuleRef; figures: Figures; difference: Record<string, string>; createdAt: string }[];
}

export interface CostFigures {
  grossMinor: string;
  employeeDeductionsMinor: string;
  netMinor: string;
  employerContributionsMinor: string;
  employerCostMinor: string;
}

/** E20 / US-099: the year's payroll cost, told apart from net pay. */
export interface PayrollCostSummary {
  year: number;
  months: (CostFigures & { period: string; runs: number })[];
  employees: (CostFigures & { id: string; name: string })[];
  totals: CostFigures & { costPerHundredNetMinor: string | null };
  draftsLeftOut: number;
}

export interface ContributionConfirmation {
  id: string;
  reference: string;
  amountMinor: string;
  confirmedOn: string;
  createdAt: string;
}

/** E20 / US-100: a month's TSS — owed, paid, and apart from paid, confirmed or not (FR-213, FR-218). */
export interface ContributionMonth {
  period: string;
  owedMinor: string;
  employeeShareMinor: string;
  employerShareMinor: string;
  runs: number;
  employees: { id: string; name: string; employeeShareMinor: string; employerShareMinor: string }[];
  payment: { id: string; amountMinor: string; paidOn: string; account: { id: string; name: string | null; templateKey: string | null }; entryId: string } | null;
  outstandingMinor: string;
  status: 'owed' | 'unconfirmed' | 'confirmed';
  confirmation: (ContributionConfirmation & { differenceMinor: string }) | null;
  conflicts: ContributionConfirmation[];
}
