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
  paymentConnected: false;
}

/** The checkout codes, so each refusal has words (web test). */
export const CHECKOUT_ERRORS = ['disclosure_missing', 'cadence_card_only', 'offer_expired', 'offer_stale', 'subscription_exists', 'forbidden'] as const;
