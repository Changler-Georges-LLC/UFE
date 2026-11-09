import type { CommitmentState, DimensionKind } from '@ufe/shared';

/** US-121: cost centres, projects, their report and commitments, as `GET /dimensions?month=` returns them. */
export interface ValueView {
  id: string;
  kind: DimensionKind;
  name: string;
  archived: boolean;
}

export interface ReportRow {
  valueId: string | null;
  incomeMinor: string;
  expenseMinor: string;
  resultMinor: string;
  budget: { incomeMinor: string; expenseMinor: string } | null;
  committedMinor: string;
  remainingMinor: string | null;
}

export interface CommitmentView {
  id: string;
  description: string;
  supplierId: string | null;
  supplierName: string | null;
  amountMinor: string;
  expectedOn: string;
  costCentreId: string | null;
  projectId: string | null;
  state: CommitmentState;
  billId: string | null;
  closedNote: string | null;
  closedAt: string | null;
}

export interface DimensionsView {
  month: string;
  values: ValueView[];
  report: Record<DimensionKind, { rows: ReportRow[]; totals: { incomeMinor: string; expenseMinor: string; resultMinor: string } }>;
  commitments: CommitmentView[];
}

export const DIMENSION_ERRORS = [
  'name_taken',
  'dimension_required',
  'dimension_kind_mismatch',
  'dimension_archived',
  'nothing_to_tag',
  'commitment_closed',
  'bill_not_found',
  'supplier_not_found',
  'dimension_invalid',
  'validation_failed',
  'generic',
] as const;
