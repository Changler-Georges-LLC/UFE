import type { ObligationCadence, ObligationKind } from '../db/schema';

export interface CommitmentLine {
  obligationId: string;
  payee: string;
  kind: ObligationKind;
  cadence: ObligationCadence;
  amountMinor: string;
  /** What it costs in an average month: yearly ÷ 12, biweekly × 26 ÷ 12, twice-monthly × 2. */
  monthlyMinor: string;
}

export interface Commitments {
  monthlyMinor: string;
  lines: CommitmentLine[];
}

/** Payments a year for each cadence; a one-off is not a monthly commitment. */
const PER_YEAR: Record<Exclude<ObligationCadence, 'once'>, bigint> = { monthly: 12n, twice_monthly: 24n, biweekly: 26n, yearly: 1n };

/** Average monthly cost of one payment at this cadence, rounded half up to the minor unit. */
export function monthlyEquivalent(amountMinor: bigint, cadence: Exclude<ObligationCadence, 'once'>): bigint {
  return (amountMinor * PER_YEAR[cadence] * 2n + 12n) / 24n;
}

/**
 * FR-062: the space's committed outflows in an average month — every recurring obligation running
 * today (bills, subscriptions, instalment plans of debts still owed), each brought to a monthly figure.
 * One-off and informal obligations are not monthly commitments and stay out.
 */
export function committedOutflows(
  rows: { id: string; payee: string; kind: ObligationKind; cadence: ObligationCadence; amountMinor: bigint; startsOn: string; endsOn: string | null; debtSettled: boolean }[],
  today: string,
): Commitments {
  const lines = rows
    .filter((o) => o.cadence !== 'once' && o.kind !== 'informal' && o.startsOn <= today && (o.endsOn === null || o.endsOn >= today) && !o.debtSettled)
    .map((o) => ({
      obligationId: o.id,
      payee: o.payee,
      kind: o.kind,
      cadence: o.cadence,
      amountMinor: o.amountMinor.toString(),
      monthlyMinor: monthlyEquivalent(o.amountMinor, o.cadence as Exclude<ObligationCadence, 'once'>).toString(),
    }))
    .sort((a, b) => Number(BigInt(b.monthlyMinor) - BigInt(a.monthlyMinor)) || a.payee.localeCompare(b.payee));
  return { monthlyMinor: lines.reduce((s, l) => s + BigInt(l.monthlyMinor), 0n).toString(), lines };
}
