import type { AccrualKind, AccrualState } from '@ufe/shared';

/** US-119: an accrual, prepayment or deferred item, as `GET /accruals` returns it. */
export interface AccrualView {
  id: string;
  kind: AccrualKind;
  description: string;
  amountMinor: string;
  counterAccountId: string;
  moneyAccountId: string | null;
  recognizedOn: string;
  openingEntryId: string | null;
  firstMonth: string;
  months: number;
  state: AccrualState;
  schedule: { period: string; amountMinor: string; status: 'posted' | 'planned' | 'cancelled'; entryId: string | null }[];
  releasedMinor: string;
  nextPeriod: string | null;
  settlement: { settledOn: string; actualMinor: string; reversedMinor: string; reversalEntryId: string | null; actualEntryId: string | null; paymentAccountId: string | null } | null;
  difference: { minor: string; note: string | null; notedAt: string | null } | null;
}

export interface ReleaseResult {
  through: string;
  posted: { itemId: string; period: string; amountMinor: string; entryId: string }[];
  totalMinor: string;
  refused: { itemId: string; period: string; code: string }[];
}

export const ACCRUAL_ERRORS = [
  'date_in_future',
  'counter_account_invalid',
  'money_account_invalid',
  'first_month_before_payment',
  'amount_too_small',
  'month_not_over',
  'not_an_accrual',
  'accrual_settled',
  'before_recognition',
  'payment_account_invalid',
  'no_difference',
  'difference_explained',
  'period_locked',
  'validation_failed',
  'generic',
] as const;

/** Expenses and income UFE posts on its own — never offered as the other side of an accrual. */
export const SYSTEM_CATEGORY_KEYS = new Set(['cost_of_sales', 'sales_discounts', 'bad_debts', 'inventory_shrinkage', 'cash_over_short', 'depreciation_expense', 'impairment_loss', 'disposal_loss', 'disposal_gain', 'fx_differences', 'inventory_method_effect']);
