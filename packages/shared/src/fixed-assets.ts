/**
 * E27 / US-118 / FR-270, FR-271: how an asset loses value, as the owner states it. `straight_line`: the
 * same each month. `declining_balance`: twice the straight-line rate on what is left, switching to straight
 * line once that is larger, so the schedule still ends exactly at the residual.
 */
export const DEPRECIATION_METHODS = ['straight_line', 'declining_balance'] as const;
export type DepreciationMethod = (typeof DEPRECIATION_METHODS)[number];

/** FR-274: an impairment is the owner's judgement, never a computed fact — and it is labelled so. */
export const IMPAIRMENT_LABEL = 'judgement' as const;

/** A month as `YYYY-MM`: depreciation is posted month by month. */
export const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
