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
}

/** FR-098: the value on hand, with the method behind it and the date of its newest cost. */
export interface StockView {
  method: 'weighted_average';
  costsAsOf: string | null;
  valueMinor: string;
  items: ItemView[];
}
