import type { ValuationMethod } from '@ufe/shared';

/** US-047 / FR-095: a tracked item has stock; a service-only one is sold but never counted. */
export const ITEM_KINDS = ['tracked', 'service'] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];

export interface ItemView {
  id: string;
  name: string;
  unit: string;
  kind: ItemKind;
  costMinor: string;
  priceMinor: string;
  archived: boolean;
  /** Tracked items only. */
  onHandQuantity: string | null;
  valueMinor: string | null;
  averageCostMinor: string | null;
  lastPurchasedOn: string | null;
  /** US-122 / FR-282: the method its value is by, and the class that chose it. */
  method?: ValuationMethod;
  classId?: string | null;
}

/** FR-098: the value on hand, with the method behind it and the date of its newest cost. */
export interface StockView {
  /** FR-282: one method, or `mixed` when classes use different ones — each item then names its own. */
  method: ValuationMethod | 'mixed';
  costsAsOf: string | null;
  valueMinor: string;
  items: ItemView[];
  /** US-048: the latest adjustments, with their reasons. */
  adjustments: AdjustmentView[];
}

/** US-048 / FR-097: why stock was adjusted. Only a count correction (or "other") can add stock. */
export const ADJUSTMENT_REASONS = ['damaged', 'expired', 'theft', 'lost', 'own_use', 'count_correction', 'other'] as const;
export type AdjustmentReason = (typeof ADJUSTMENT_REASONS)[number];
export const REASONS_THAT_ADD: readonly AdjustmentReason[] = ['count_correction', 'other'];

export interface AdjustmentView {
  id: string;
  itemId: string;
  itemName: string;
  unit: string;
  movedOn: string;
  quantity: string;
  valueMinor: string;
  reason: AdjustmentReason;
  note: string | null;
}
