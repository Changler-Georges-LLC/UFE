import type { NcfKind } from '@ufe/shared';
/** US-041: a business's customers and sales, as the API returns them. */
export interface CustomerView {
  id: string;
  name: string;
  taxId: string | null;
  taxIdCheckDigitOk: boolean | null;
  email: string | null;
  phone: string | null;
  address: string | null;
  creditTermsDays: number;
  note: string | null;
  archived: boolean;
  openMinor: string;
  invoiceCount: number;
}

/** US-045 / FR-090: why an invoice is given up on. */
export const WRITE_OFF_REASONS = ['customer_unreachable', 'customer_insolvent', 'disputed', 'too_small_to_pursue', 'other'] as const;
export type WriteOffReason = (typeof WRITE_OFF_REASONS)[number];

export type SaleState = 'open' | 'part_paid' | 'paid' | 'written_off' | 'cancelled';

export interface SaleView {
  id: string;
  kind: 'cash' | 'credit';
  customerId: string | null;
  customerName: string | null;
  reference: string;
  /** Quick win: when the reference is an NCF, its series and type. */
  ncf: { series: 'B' | 'E'; type: string; kind: NcfKind } | null;
  soldOn: string;
  dueOn: string | null;
  moneyAccountId: string | null;
  totalMinor: string;
  /** Quick win: the ITBIS within the total. */
  itbisMinor: string;
  outstandingMinor: string;
  promisedOn: string | null;
  promiseChanges: number;
  state: SaleState;
  note: string | null;
  /** US-042: money received against it, each with any early-settlement discount. */
  payments: { id: string; paidOn: string; amountMinor: string; discountMinor: string; moneyAccountId: string; note: string | null }[];
  /** US-045: when it was written off, for how much and why. */
  writeOff: { writtenOffOn: string; amountMinor: string; reason: WriteOffReason; note: string | null } | null;
  lines: { lineNo: number; description: string; quantity: string; unitPriceMinor: string; amountMinor: string; revenueAccountId: string; itemId: string | null }[];
  /** US-047 / FR-096: what the tracked goods sold cost; null when none were. */
  costOfGoodsMinor: string | null;
  createdAt: string;
}

export interface SalesMonth {
  month: string;
  revenueMinor: string;
  cashMinor: string;
  creditMinor: string;
  sales: SaleView[];
}

/** "1,5" or "1.5" → 1500 thousandths — the same rule the API applies; null otherwise. */
export function parseQuantity(text: string): bigint | null {
  const m = text.trim().replace(',', '.').match(/^(\d{1,9})(?:\.(\d{1,3}))?$/);
  if (!m) return null;
  const milli = BigInt(m[1]!) * 1000n + BigInt((m[2] ?? '').padEnd(3, '0'));
  return milli > 0n ? milli : null;
}

/** Quantity × price to the minor unit, rounded half up — the amount the API will post. */
export function lineAmount(quantityMilli: bigint, unitPriceMinor: bigint): bigint {
  return (quantityMilli * unitPriceMinor + 500n) / 1000n;
}

/** The quantity as the API expects it: "1.5", never a localised comma. */
export function quantityText(milli: bigint): string {
  const whole = milli / 1000n;
  const rest = (milli % 1000n).toString().padStart(3, '0').replace(/0+$/, '');
  return rest ? `${whole}.${rest}` : whole.toString();
}

/** An RNC (9 digits) or cédula (11) with its dashes and spaces dropped; null when it is neither. */
export { cleanTaxId } from '@ufe/shared';

/** US-043 / FR-088: how far past its due date an invoice is. */
export const AGEING_BUCKETS = ['current', 'd1_30', 'd31_60', 'd61_90', 'd90_plus'] as const;
export type AgeingBucket = (typeof AGEING_BUCKETS)[number];

export interface AgeingRow {
  saleId: string;
  reference: string;
  customerId: string;
  customerName: string;
  soldOn: string;
  dueOn: string;
  daysPastDue: number;
  bucket: AgeingBucket;
  outstandingMinor: string;
  promisedOn: string | null;
  promiseChanges: number;
  promiseBroken: boolean;
}

export interface Ageing {
  asOf: string;
  totals: Record<AgeingBucket, string> & { all: string };
  customers: { customerId: string; customerName: string; totals: Record<AgeingBucket, string> & { all: string } }[];
  invoices: AgeingRow[];
}

/** The date in `?fecha=`, when it is a real day not after today; otherwise today. */
export function ageingDate(raw: string | string[] | undefined, today: string): string {
  const value = typeof raw === 'string' ? raw : '';
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && value <= today ? value : today;
}

/** US-046 / FR-091, FR-092: the two control accounts, checked after every posting. */
export const CONTROLS = ['receivables', 'payables', 'inventory'] as const;
export type Control = (typeof CONTROLS)[number];

export interface ControlsView {
  controls: { control: Control; ledgerMinor: string; openItemsMinor: string; matches: boolean }[];
  /** While true the business posts nothing; a re-check that finds the books matching clears it. */
  blocked: boolean;
  incidents: { id: string; control: Control; ledgerMinor: string; openItemsMinor: string; detectedAt: string; resolvedAt: string | null }[];
}
