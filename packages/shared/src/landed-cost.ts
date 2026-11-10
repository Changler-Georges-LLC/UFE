/**
 * E28 / US-123 / FR-284: how freight, duty and the rest are spread over the goods they brought in —
 * by each line's value, or by its quantity. Either way the shares sum exactly to the charges (INV-35).
 */
export const LANDED_COST_BASES = ['value', 'quantity'] as const;
export type LandedCostBasis = (typeof LANDED_COST_BASES)[number];
