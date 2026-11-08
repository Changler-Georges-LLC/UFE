/**
 * E14 / FR-149, FR-150, FR-155: the four plans, the five cadences, and what each plan unlocks — per
 * space (the plan belongs to the space). One definition for the API that enforces it and the web that
 * explains it.
 */
export const PLANS = ['gratis', 'personal', 'hogar', 'negocio'] as const;
export type Plan = (typeof PLANS)[number];

export const CADENCES = ['quincenal', 'mensual', 'trimestral', 'semestral', 'anual'] as const;
export type Cadence = (typeof CADENCES)[number];

/** What a plan can unlock. Everything not listed here is free on every plan. */
export const CAPABILITIES = ['imports', 'documents', 'budgets', 'goals', 'assets', 'dependents', 'members', 'household', 'business'] as const;
export type Capability = (typeof CAPABILITIES)[number];

/** Shared by every paid plan, inside its own space. */
const EXTRAS: Capability[] = ['imports', 'documents', 'budgets', 'goals', 'assets', 'dependents'];

export const PLAN_CAPABILITIES: Record<Plan, readonly Capability[]> = {
  gratis: [],
  personal: EXTRAS,
  hogar: [...EXTRAS, 'members', 'household'],
  negocio: [...EXTRAS, 'members', 'business'],
};

/**
 * Where each capability exists at all. A plan gate only speaks where the thing could be done: in a
 * space where it does not exist, the route refuses on its own terms ("only in a household").
 */
export const CAPABILITY_KINDS: Record<Capability, readonly ('personal' | 'household' | 'business')[]> = {
  imports: ['personal', 'household', 'business'],
  documents: ['personal', 'household', 'business'],
  budgets: ['personal', 'household', 'business'],
  goals: ['personal', 'household', 'business'],
  assets: ['personal', 'household', 'business'],
  dependents: ['personal', 'household'],
  members: ['household', 'business'],
  household: ['household'],
  business: ['business'],
};

/** The paid plan each kind of space has: a personal space is on Personal, a household on Hogar, a business on Negocio. */
export const PAID_PLAN_FOR_KIND: Record<'personal' | 'household' | 'business', Exclude<Plan, 'gratis'>> = {
  personal: 'personal',
  household: 'hogar',
  business: 'negocio',
};

/**
 * FR-155: never gated, on any plan — named so the price page can say it, and so the API test can
 * check that none of these routes carries a plan requirement.
 */
export const NEVER_GATED = ['export', 'deletion', 'security', 'audit', 'available_money', 'year_review'] as const;

/** FR-156: the trial, without a card, and its single reminder. */
export const TRIAL_DAYS = 14;
export const TRIAL_REMINDER_DAY = 11;
