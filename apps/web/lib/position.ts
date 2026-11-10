/** E30 / US-129: the complete position, as `GET /spaces/:id/position` returns it. */
type Status = 'shown' | 'partial' | 'missing';
type PolicyKind = 'health' | 'life' | 'vehicle' | 'home' | 'business' | 'travel' | 'other';

export interface PositionView {
  asOf: string;
  since: string;
  currency: string;
  liquidity: {
    status: Status;
    missing: 'nothing_recorded' | null;
    accounts: { id: string; code: string; name: string | null; templateKey: string | null; moneyKind: string; balanceMinor: string }[];
    totalMinor: string;
    cardsOwedMinor: string;
    then: { asOf: string; totalMinor: string };
  };
  netWorth: {
    status: Status;
    missing: 'nothing_recorded' | null;
    assetsMinor: string;
    liabilitiesMinor: string;
    netMinor: string;
    parts: { moneyMinor: string; otherAccountsMinor: string; registerMinor: string };
    unvalued: { id: string; description: string }[];
    then: { asOf: string; netMinor: string; unvaluedCount: number };
  };
  protection: {
    status: Status;
    missing: 'none_recorded' | null;
    inForce: { id: string; insurer: string; kind: PolicyKind; insured: string; currency: string; sumInsuredMinor: string | null; endsOn: string | null; renewingSoon: boolean }[];
    lapsed: { id: string; insurer: string; kind: PolicyKind; insured: string; endedTermOn: string | null }[];
    kindsCovered: PolicyKind[];
  };
  resilience: {
    status: Status;
    missing: 'no_money_recorded' | 'no_commitments' | null;
    reservesMinor: string;
    monthlyCommittedMinor: string;
    months: string | null;
    commitments: { obligationId: string; payee: string; kind: string; cadence: string; amountMinor: string; monthlyMinor: string }[];
    emergencyFund: { name: string; monthsAimed: number; targetMinor: string; savedMinor: string | null } | null;
    then: { asOf: string; reservesMinor: string; monthlyCommittedMinor: string; months: string | null };
  };
  longTerm: {
    status: Status;
    missing: 'none_recorded' | null;
    retirement: { fund: string; asOf: string; currency: string; balanceMinor: string; source: string }[];
    retirementTotals: { currency: string; balanceMinor: string }[];
    goals: { id: string; name: string; targetMinor: string; targetDate: string; savedMinor: string | null }[];
    retirementKeptHere: boolean;
  };
}

/** The five sections, always in this order and always all of them (FR-302, FR-304). */
export const POSITION_SECTIONS = ['liquidity', 'netWorth', 'protection', 'resilience', 'longTerm'] as const;

/** Where each section's records are kept, for a section shown as missing. */
export const POSITION_RECORD_AT: Record<(typeof POSITION_SECTIONS)[number], string> = {
  liquidity: '/disponible',
  netWorth: '/bienes',
  protection: '/seguros',
  resilience: '/compromisos',
  longTerm: '/metas',
};

/** A comparison day from the address, when it is a real date; the API refuses one that is not in the past. */
export function sinceParam(value: unknown): string | null {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) ? value : null;
}

/** The change since the earlier day, signed, for the person's own figures only. */
export function change(now: string, then: string): bigint {
  return BigInt(now) - BigInt(then);
}
