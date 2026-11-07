/** US-041: a business's customers and sales, as the API returns them. */
export interface CustomerView {
  id: string;
  name: string;
  taxId: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
  creditTermsDays: number;
  note: string | null;
  archived: boolean;
  openMinor: string;
  invoiceCount: number;
}

export type SaleState = 'open' | 'part_paid' | 'paid' | 'written_off' | 'cancelled';

export interface SaleView {
  id: string;
  kind: 'cash' | 'credit';
  customerId: string | null;
  customerName: string | null;
  reference: string;
  soldOn: string;
  dueOn: string | null;
  moneyAccountId: string | null;
  totalMinor: string;
  outstandingMinor: string;
  state: SaleState;
  note: string | null;
  /** US-042: money received against it, each with any early-settlement discount. */
  payments: { id: string; paidOn: string; amountMinor: string; discountMinor: string; moneyAccountId: string; note: string | null }[];
  lines: { lineNo: number; description: string; quantity: string; unitPriceMinor: string; amountMinor: string; revenueAccountId: string }[];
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
export function cleanTaxId(text: string): string | null {
  const digits = text.replace(/[\s-]/g, '');
  return /^([0-9]{9}|[0-9]{11})$/.test(digits) ? digits : null;
}
