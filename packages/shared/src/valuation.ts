/**
 * E28 / US-122 / FR-281: how stock taken out is costed. `weighted_average`: everything on hand at one
 * average. `fifo`: first in, first out — what was bought first is what is sold first. Both are allowed
 * under the IFRS for SMEs; LIFO is not, so it is not offered.
 */
export const VALUATION_METHODS = ['weighted_average', 'fifo'] as const;
export type ValuationMethod = (typeof VALUATION_METHODS)[number];
export const DEFAULT_VALUATION_METHOD: ValuationMethod = 'weighted_average';
