import type { LandedCostBasis } from '@ufe/shared';

/** US-123: a purchase of goods, as the landed-cost page lists it. */
export interface PurchaseView {
  id: string;
  itemId: string;
  itemName: string;
  unit: string;
  movedOn: string;
  quantity: string;
  valueMinor: string;
  landedMinor: string;
  eligible: boolean;
}

export interface LandedCostView {
  id: string;
  landedOn: string;
  reference: string | null;
  basis: LandedCostBasis;
  totalChargesMinor: string;
  entryId: string;
  charges: { lineNo: number; description: string; amountMinor: string; moneyAccountId: string }[];
  allocations: { purchaseId: string; itemId: string; itemName: string; weight: string; allocatedMinor: string }[];
}

export const LANDED_COST_ERRORS = ['purchases_required', 'purchase_not_found', 'before_purchase', 'goods_already_moved', 'money_account_invalid', 'date_in_future', 'validation_failed', 'generic'] as const;

/**
 * INV-14, the same rule the server applies: shares in proportion to the weights, the units left over to the
 * largest remainders (ties to the earlier), so the preview a person sees is what will be posted.
 */
export function previewShares(total: bigint, weights: bigint[]): bigint[] {
  const sum = weights.reduce((s, w) => s + w, 0n);
  if (sum <= 0n || weights.length === 0) return weights.map(() => 0n);
  const parts = weights.map((w) => (total * w) / sum);
  let left = total - parts.reduce((s, p) => s + p, 0n);
  const order = weights.map((w, i) => ({ i, r: (total * w) % sum })).sort((a, b) => (a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1));
  for (const { i } of order) {
    if (left === 0n) break;
    parts[i]! += 1n;
    left -= 1n;
  }
  return parts;
}

/** A quantity as the API writes it ("10", "2.5") in thousandths, for the quantity basis. */
export const quantityMilli = (q: string): bigint => {
  const [w, f = ''] = q.split('.');
  return BigInt(w!) * 1000n + BigInt(f.padEnd(3, '0').slice(0, 3));
};
