export type ObligationKind = 'one_off' | 'recurring_bill' | 'subscription' | 'instalment_plan' | 'informal';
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
  provenance: 'ledger' | 'user_reported' | null;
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
}

/** The kinds US-023 records; instalment plans and informal agreements come with their own stories. */
export const RECORDABLE_KINDS = ['recurring_bill', 'subscription', 'one_off'] as const;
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
