import type { NcfKind } from '@ufe/shared';
/** US-044: a business's suppliers and their bills, as the API returns them. */
export interface SupplierView {
  id: string;
  name: string;
  taxId: string | null;
  taxIdCheckDigitOk: boolean | null;
  email: string | null;
  phone: string | null;
  address: string | null;
  paymentTermsDays: number;
  note: string | null;
  archived: boolean;
  owedMinor: string;
  billCount: number;
}

export type BillState = 'open' | 'part_paid' | 'paid' | 'cancelled';

export interface BillView {
  id: string;
  supplierId: string;
  supplierName: string;
  reference: string | null;
  /** Quick win: when the reference is an NCF, its series and type. */
  ncf: { series: 'B' | 'E'; type: string; kind: NcfKind } | null;
  billedOn: string;
  dueOn: string;
  totalMinor: string;
  /** Quick win: the ITBIS within the total. */
  itbisMinor: string;
  outstandingMinor: string;
  state: BillState;
  note: string | null;
  lines: { lineNo: number; description: string; amountMinor: string; expenseAccountId: string; itemId: string | null; quantity: string | null }[];
  payments: { id: string; paidOn: string; amountMinor: string; moneyAccountId: string; note: string | null }[];
  createdAt: string;
}

export interface PurchasesMonth {
  month: string;
  billedMinor: string;
  paidMinor: string;
  bills: BillView[];
}
