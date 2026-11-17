import type { AccountType, MoneyKind, SpaceKind } from '../db/schema';

/**
 * FR-021: the chart of accounts each new space starts with. Names live in the web app's text files
 * under `accounts.<key>`, so the same chart reads in Spanish, English or French. Groups organise and
 * never receive postings. Keys are stable forever: they are how a template account is recognised.
 */
export interface TemplateAccount {
  key: string;
  code: string;
  type: AccountType;
  group?: true;
  parent?: string;
  moneyKind?: MoneyKind;
}

const groups = (types: AccountType[]): TemplateAccount[] =>
  types.map((type, i) => ({ key: `group_${type}`, code: String(i + 1), type, group: true }));

const ALL_GROUPS = groups(['asset', 'liability', 'equity', 'income', 'expense']);

const personal: TemplateAccount[] = [
  ...ALL_GROUPS,
  { key: 'cash', code: '1100', type: 'asset', parent: 'group_asset', moneyKind: 'cash' },
  { key: 'bank', code: '1200', type: 'asset', parent: 'group_asset', moneyKind: 'bank' },
  { key: 'savings', code: '1300', type: 'asset', parent: 'group_asset', moneyKind: 'savings' },
  { key: 'credit_card', code: '2100', type: 'liability', parent: 'group_liability', moneyKind: 'credit_card' },
  { key: 'loans', code: '2200', type: 'liability', parent: 'group_liability' },
  { key: 'opening_balance', code: '3100', type: 'equity', parent: 'group_equity' },
  { key: 'salary', code: '4100', type: 'income', parent: 'group_income' },
  // Quick win: the Regalía pascual, its own line so the year's taxable salary leaves it out.
  { key: 'christmas_salary', code: '4150', type: 'income', parent: 'group_income' },
  { key: 'freelance_income', code: '4200', type: 'income', parent: 'group_income' },
  { key: 'other_income', code: '4900', type: 'income', parent: 'group_income' },
  { key: 'food', code: '5100', type: 'expense', parent: 'group_expense' },
  { key: 'housing', code: '5200', type: 'expense', parent: 'group_expense' },
  { key: 'utilities', code: '5300', type: 'expense', parent: 'group_expense' },
  { key: 'transport', code: '5400', type: 'expense', parent: 'group_expense' },
  { key: 'health', code: '5500', type: 'expense', parent: 'group_expense' },
  { key: 'education', code: '5600', type: 'expense', parent: 'group_expense' },
  { key: 'family_support', code: '5700', type: 'expense', parent: 'group_expense' },
  // FR-039: where payslip deductions land, one account per deduction type.
  { key: 'income_tax', code: '5810', type: 'expense', parent: 'group_expense' },
  { key: 'health_contribution', code: '5820', type: 'expense', parent: 'group_expense' },
  { key: 'pension_contribution', code: '5830', type: 'expense', parent: 'group_expense' },
  { key: 'other_deductions', code: '5890', type: 'expense', parent: 'group_expense' },
  { key: 'interest_expense', code: '5850', type: 'expense', parent: 'group_expense' },
  { key: 'other_expense', code: '5900', type: 'expense', parent: 'group_expense' },
  { key: 'cash_over_short', code: '5950', type: 'expense', parent: 'group_expense' },
];

const household: TemplateAccount[] = [
  ...ALL_GROUPS,
  { key: 'cash', code: '1100', type: 'asset', parent: 'group_asset', moneyKind: 'cash' },
  { key: 'household_bank', code: '1200', type: 'asset', parent: 'group_asset', moneyKind: 'bank' },
  { key: 'member_receivables', code: '1300', type: 'asset', parent: 'group_asset' },
  { key: 'member_payables', code: '2100', type: 'liability', parent: 'group_liability' },
  { key: 'opening_balance', code: '3100', type: 'equity', parent: 'group_equity' },
  { key: 'other_income', code: '4900', type: 'income', parent: 'group_income' },
  { key: 'food', code: '5100', type: 'expense', parent: 'group_expense' },
  { key: 'housing', code: '5200', type: 'expense', parent: 'group_expense' },
  { key: 'utilities', code: '5300', type: 'expense', parent: 'group_expense' },
  { key: 'education', code: '5600', type: 'expense', parent: 'group_expense' },
  { key: 'health', code: '5500', type: 'expense', parent: 'group_expense' },
  { key: 'dependents', code: '5800', type: 'expense', parent: 'group_expense' },
  { key: 'interest_expense', code: '5850', type: 'expense', parent: 'group_expense' },
  { key: 'other_expense', code: '5900', type: 'expense', parent: 'group_expense' },
  { key: 'cash_over_short', code: '5950', type: 'expense', parent: 'group_expense' },
];

const business: TemplateAccount[] = [
  ...ALL_GROUPS,
  { key: 'cash_register', code: '1100', type: 'asset', parent: 'group_asset', moneyKind: 'cash' },
  { key: 'bank', code: '1200', type: 'asset', parent: 'group_asset', moneyKind: 'bank' },
  { key: 'receivables', code: '1300', type: 'asset', parent: 'group_asset' },
  { key: 'inventory', code: '1400', type: 'asset', parent: 'group_asset' },
  // US-119 / FR-275: paid ahead and used up month by month — moved only by its schedule.
  { key: 'prepaid_expenses', code: '1450', type: 'asset', parent: 'group_asset' },
  // Quick win: ITBIS paid on purchases (adelantado), set against what sales collect.
  { key: 'itbis_receivable', code: '1460', type: 'asset', parent: 'group_asset' },
  // US-118 / FR-270: what the business owns to use, and how much of it has been used up — moved only by the asset register.
  { key: 'fixed_assets', code: '1500', type: 'asset', parent: 'group_asset' },
  { key: 'accumulated_depreciation', code: '1590', type: 'asset', parent: 'group_asset' },
  { key: 'payables', code: '2100', type: 'liability', parent: 'group_liability' },
  { key: 'loans', code: '2200', type: 'liability', parent: 'group_liability' },
  // US-119 / FR-275: expenses incurred before their bill, and income received before it is earned.
  { key: 'accrued_liabilities', code: '2300', type: 'liability', parent: 'group_liability' },
  { key: 'deferred_income', code: '2400', type: 'liability', parent: 'group_liability' },
  // Quick win: ITBIS charged on sales, owed to the DGII.
  { key: 'itbis_payable', code: '2500', type: 'liability', parent: 'group_liability' },
  // E20: what a payroll run owes until it is paid — the TSS (both shares), the ISR withheld, the net pay.
  { key: 'tss_payable', code: '2600', type: 'liability', parent: 'group_liability' },
  { key: 'isr_withheld_payable', code: '2610', type: 'liability', parent: 'group_liability' },
  { key: 'wages_payable', code: '2620', type: 'liability', parent: 'group_liability' },
  { key: 'owner_capital', code: '3100', type: 'equity', parent: 'group_equity' },
  { key: 'owner_drawings', code: '3200', type: 'equity', parent: 'group_equity' },
  { key: 'sales', code: '4100', type: 'income', parent: 'group_income' },
  // US-118 / FR-273: selling an asset for more than its book value.
  { key: 'disposal_gain', code: '4800', type: 'income', parent: 'group_income' },
  { key: 'cost_of_sales', code: '5100', type: 'expense', parent: 'group_expense' },
  // US-042 / FR-094: an early-settlement discount, its own line — never netted silently into a payment.
  { key: 'sales_discounts', code: '5150', type: 'expense', parent: 'group_expense' },
  // US-045 / FR-090: what a written-off invoice still owed — an honest expense, not a vanished receivable.
  { key: 'bad_debts', code: '5160', type: 'expense', parent: 'group_expense' },
  // US-048 / RCP-23: stock lost, damaged or stolen — shrinkage made visible, not absorbed into cost of sales.
  { key: 'inventory_shrinkage', code: '5170', type: 'expense', parent: 'group_expense' },
  // US-122 / FR-283: what adopting a valuation method moved the stock's value by, in the period it was adopted.
  { key: 'inventory_method_effect', code: '5180', type: 'expense', parent: 'group_expense' },
  { key: 'rent', code: '5200', type: 'expense', parent: 'group_expense' },
  { key: 'utilities', code: '5300', type: 'expense', parent: 'group_expense' },
  { key: 'wages', code: '5400', type: 'expense', parent: 'group_expense' },
  // E20: the employer's own SFS and AFP — a cost on top of wages, never taken from the employee.
  { key: 'employer_contributions', code: '5410', type: 'expense', parent: 'group_expense' },
  { key: 'bank_fees', code: '5500', type: 'expense', parent: 'group_expense' },
  // US-118 / FR-271, FR-273, FR-274: the month's share of an asset's cost, a judged loss of value, and selling below book value.
  { key: 'depreciation_expense', code: '5600', type: 'expense', parent: 'group_expense' },
  { key: 'impairment_loss', code: '5650', type: 'expense', parent: 'group_expense' },
  { key: 'disposal_loss', code: '5700', type: 'expense', parent: 'group_expense' },
  { key: 'interest_expense', code: '5850', type: 'expense', parent: 'group_expense' },
  // US-120 / RCP-29: what revaluing balances held in other currencies gained or lost — net, on one line.
  { key: 'fx_differences', code: '5870', type: 'expense', parent: 'group_expense' },
  { key: 'other_expense', code: '5900', type: 'expense', parent: 'group_expense' },
  { key: 'cash_over_short', code: '5950', type: 'expense', parent: 'group_expense' },
];

export const CHART_TEMPLATES: Record<SpaceKind, readonly TemplateAccount[]> = { personal, household, business };

/**
 * DEV-027: template categories the product posts to on its own — payslip deductions, the default
 * income accounts, cash over/short. They can be renamed but never archived or merged away, or the
 * flows that rely on them would have nowhere to post.
 */
export const REQUIRED_CATEGORY_KEYS: ReadonlySet<string> = new Set([
  'salary',
  'freelance_income',
  'income_tax',
  'health_contribution',
  'pension_contribution',
  'other_deductions',
  'cash_over_short',
  'interest_expense',
]);
