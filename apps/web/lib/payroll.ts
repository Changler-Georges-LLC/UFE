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
