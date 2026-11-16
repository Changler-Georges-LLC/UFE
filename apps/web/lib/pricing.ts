import type { Cadence, Capability, PaymentMethod, Plan } from '@ufe/shared';

/** US-075: the catalogue as GET /v1/plans gives it. */
export interface Catalogue {
  version: number;
  market: string;
  currency: string;
  placeholder: boolean;
  plans: { plan: Plan; unlocks: Capability[]; prices: { cadence: Cadence; amountMinor: string }[] }[];
  neverGated: string[];
}

export interface Offer {
  id: string;
  plan: Exclude<Plan, 'gratis'>;
  cadence: Cadence;
  method: PaymentMethod;
  catalogueVersion: number;
  placeholder: boolean;
  currency: string;
  amountMinor: string;
  periodMonths: number;
  cadences: { cadence: Cadence; amountMinor: string; methods: PaymentMethod[] }[];
  renewal: { automatic: true; every: Cadence; until: 'cancelled' };
  cancellation: { selfService: true; path: string; takesEffect: 'period_end'; dataKept: true };
  disclosures: string[];
  expiresAt: string;
}

export interface Subscription {
  id: string;
  plan: Exclude<Plan, 'gratis'>;
  cadence: Cadence;
  method: PaymentMethod;
  amountMinor: string;
  currency: string;
  status: 'awaiting_payment' | 'active' | 'past_due' | 'cancelled' | 'ended';
  createdAt: string;
  anchor: 'payday' | 'start' | null;
  startsOn: string | null;
  paidThrough: string | null;
  card: { brand: string; last4: string } | null;
  cancelAt: string | null;
}

/** US-076: one charge, planned or made. */
export interface ChargeSlot {
  dueOn: string;
  periodStart: string;
  periodEnd: string;
  amountMinor: string;
  prorated: boolean;
  status?: 'pending' | 'succeeded' | 'failed';
}

export const ANCHORS = ['payday', 'start'] as const;
export const CARD_ERRORS = ['card_rejected', 'payments_unavailable', 'not_card', 'no_order'] as const;

/** The checkout codes, so each refusal has words (web test). */
export const CHECKOUT_ERRORS = ['disclosure_missing', 'cadence_card_only', 'offer_expired', 'offer_stale', 'subscription_exists', 'forbidden'] as const;
