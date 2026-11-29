import type { NonWorkingDay } from '@ufe/shared';
export type ObligationKind = 'one_off' | 'recurring_bill' | 'subscription' | 'instalment_plan' | 'informal' | 'family_support';
export type ObligationCadence = 'once' | 'monthly' | 'twice_monthly' | 'biweekly' | 'yearly';

export interface DueInstance {
  obligationId: string;
  kind: ObligationKind;
  payee: string;
  categoryAccountId: string;
  scheduledOn: string;
  dueOn: string;
  amountMinor: string;
  amended: boolean;
  state: 'upcoming' | 'due' | 'lapsed' | 'paid' | 'skipped';
  provenance: 'ledger' | 'user_reported' | 'provider_verified' | null;
  /** US-116: the provider's confirmation that paid it. */
  confirmationFactId: string | null;
  paidOn: string | null;
  spendId: string | null;
  skipReason: string | null;
  note: string | null;
  settledAt: string | null;
}

export interface ObligationView {
  id: string;
  kind: ObligationKind;
  payee: string;
  amountMinor: string;
  categoryAccountId: string;
  cadence: ObligationCadence;
  dayOfMonth: number | null;
  startsOn: string;
  endsOn: string | null;
  note: string | null;
  /** US-038: for support sent abroad, the ISO 3166 country it goes to. */
  destinationCountry?: string | null;
  /** US-039: in a household, who the bill belongs to and in what share (basis points). */
  shares?: { memberUserId: string; email: string; shareBps: number }[];
  merged?: boolean;
  next: DueInstance | null;
  createdAt: string;
}

export interface ObligationsOutlook {
  asOf: string;
  through: string;
  dueSoon: DueInstance[];
  lapsed: DueInstance[];
  settled: DueInstance[];
  obligations: ObligationView[];
  totals: { dueSoonMinor: string; lapsedMinor: string };
  /** Due dates that fall on a weekend or a public holiday, keyed by date. */
  nonWorkingDays: Record<string, NonWorkingDay>;
}

/** The kinds US-023 records; instalment plans and informal agreements come with their own stories. */
export const RECORDABLE_KINDS = ['recurring_bill', 'subscription', 'family_support', 'one_off'] as const;
export const REPEATING_CADENCES = ['monthly', 'twice_monthly', 'biweekly', 'yearly'] as const;

/** Where an action on one instance goes; the scheduled date names it even when it was moved. */
export function instancePath(spaceId: string, i: Pick<DueInstance, 'obligationId' | 'scheduledOn'>, action?: 'pay' | 'mark-paid' | 'skip'): string {
  const base = `/v1/spaces/${spaceId}/obligations/${i.obligationId}/instances/${i.scheduledOn}`;
  return action ? `${base}/${action}` : base;
}

/** One line of the home card: a bill's instance, or money owed to a person. */
export interface ComingDue {
  key: string;
  label: string;
  /** Set for money owed to a person, so the card can say "a Ana". */
  person: string | null;
  dueOn: string;
  amountMinor: string;
}

/**
 * US-027: what comes due between today and `through`, oldest first — the instances still owed and the
 * money promised to people — and how many instances already passed unpaid.
 */
export function comingDue(
  outlook: Pick<ObligationsOutlook, 'dueSoon' | 'lapsed'>,
  owedToPeople: { id: string; counterparty: string; promisedOn: string; outstandingMinor: string; state: string; direction: string }[],
  today: string,
  through: string,
): { items: ComingDue[]; lapsedCount: number } {
  const items: ComingDue[] = [
    ...outlook.dueSoon
      .filter((i) => i.dueOn <= through)
      .map((i) => ({ key: `o:${i.obligationId}:${i.scheduledOn}`, label: i.payee, person: null, dueOn: i.dueOn, amountMinor: i.amountMinor })),
    ...owedToPeople
      .filter((a) => a.direction === 'i_owe' && a.state === 'open' && a.promisedOn >= today && a.promisedOn <= through)
      .map((a) => ({ key: `a:${a.id}`, label: a.counterparty, person: a.counterparty, dueOn: a.promisedOn, amountMinor: a.outstandingMinor })),
  ].sort((x, y) => x.dueOn.localeCompare(y.dueOn) || x.label.localeCompare(y.label));
  const lapsedPeople = owedToPeople.filter((a) => a.direction === 'i_owe' && a.state === 'overdue').length;
  return { items, lapsedCount: outlook.lapsed.length + lapsedPeople };
}

/** US-038: where support is most often sent from the Dominican Republic; any other code may be typed. */
export const COMMON_DESTINATIONS = ['US', 'ES', 'PR', 'IT', 'CA', 'HT', 'VE', 'CO', 'PA', 'MX'] as const;

/** A country's name in the reader's language, from its ISO code. */
export function countryName(code: string, locale: string): string {
  try {
    return new Intl.DisplayNames([locale === 'es' ? 'es-DO' : locale], { type: 'region' }).of(code) ?? code;
  } catch {
    return code;
  }
}

/** Basis points as a percentage for people: 6000 → "60", 3333 → "33.33". */
export function bpsToPercentText(bps: number): string {
  const whole = Math.floor(bps / 100);
  const rest = bps % 100;
  return rest === 0 ? String(whole) : `${whole}.${String(rest).padStart(2, '0').replace(/0$/, '')}`;
}

/** A typed percentage (up to two decimals) as basis points; null when it is not one. */
export function percentTextToBps(text: string): number | null {
  const m = text.trim().replace(',', '.').match(/^(\d{1,3})(?:\.(\d{1,2}))?$/);
  if (!m) return null;
  const bps = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  return bps >= 1 && bps <= 10000 ? bps : null;
}

/**
 * US-116: GET /v1/spaces/:id/payment-confirmations — a payment as its provider reported it. Only a confirmed
 * one carries the provider-verified label, and only that one can be recorded as paid (FR-269).
 */
export interface PaymentConfirmation {
  id: string;
  connectionId: string;
  provider: string;
  accountRef: string;
  paymentRef: string;
  payee: string;
  amountMinor: string;
  currency: string;
  paidOn: string;
  confirmationCode: string | null;
  status: 'confirmed' | 'pending' | 'failed' | 'reversed';
  label: 'provider_verified' | null;
  reportedAt: string;
  history: { status: PaymentConfirmation['status']; reportedAt: string }[];
  recorded: { obligationId: string; scheduledOn: string; spendId: string | null } | null;
  candidates: { obligationId: string; scheduledOn: string; dueOn: string; payee: string; amountMinor: string; sameAmount: boolean }[];
}

/** Which recording errors have their own words. */
export const CONFIRMATION_ERRORS = ['confirmation_not_verified', 'confirmation_already_recorded', 'already_settled'] as const;
