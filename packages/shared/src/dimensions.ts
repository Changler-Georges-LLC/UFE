/**
 * E27 / US-121 / FR-279: the ways a business slices its results — by the part of the business (a cost
 * centre: the shop, the workshop) and by the job it was for (a project). Each value has its own budget.
 */
export const DIMENSION_KINDS = ['cost_centre', 'project'] as const;
export type DimensionKind = (typeof DIMENSION_KINDS)[number];

/** FR-280: a commitment is open until a bill arrives for it or it is called off — never a payable meanwhile. */
export const COMMITMENT_STATES = ['open', 'billed', 'cancelled'] as const;
export type CommitmentState = (typeof COMMITMENT_STATES)[number];
