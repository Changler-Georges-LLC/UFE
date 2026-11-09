import type { DepreciationMethod } from '@ufe/shared';

/**
 * E27 / US-118 / FR-271, FR-272: an asset's depreciation, month by month, from its stated policy. Posted
 * months are taken as they were posted; the months after are worked out from what is left — net book
 * value less residual over the months of life remaining — so a policy change or an impairment moves only
 * what has not been posted, and the schedule still ends exactly at the residual. Integer arithmetic only.
 */

export interface PolicyVersion {
  version: number;
  effectiveFrom: string;
  method: DepreciationMethod;
  usefulLifeMonths: number;
  residualMinor: bigint;
}

export interface ScheduleInput {
  costMinor: bigint;
  acquiredOn: string;
  disposedOn: string | null;
  /** Every version, any order; the first applies from the month of acquisition. */
  policies: PolicyVersion[];
  postings: { period: string; amountMinor: bigint; policyVersion: number; entryId: string }[];
  impairments: { impairedOn: string; amountMinor: bigint }[];
}

export interface ScheduleRow {
  period: string;
  /** FR-271: the policy version this month follows. */
  policyVersion: number;
  amountMinor: bigint;
  /** Depreciation to the end of this month, impairments not included. */
  accumulatedMinor: bigint;
  /** Cost less depreciation and impairments to the end of this month. */
  netBookValueMinor: bigint;
  entryId: string | null;
}

export const monthOf = (date: string) => date.slice(0, 7);

export function addMonths(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const total = y * 12 + (m - 1) + n;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
}

export const monthsBetween = (from: string, to: string) => {
  const [a, b] = [from, to].map((x) => x.split('-').map(Number) as [number, number]);
  return (b![0] - a![0]) * 12 + (b![1] - a![1]);
};

export const lastDayOf = (month: string) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};

/** The version in force in a month: the newest whose first month is not after it. */
export function policyFor(policies: PolicyVersion[], period: string): PolicyVersion {
  const fitting = policies.filter((p) => p.effectiveFrom <= period).sort((a, b) => b.version - a.version);
  return fitting[0] ?? [...policies].sort((a, b) => a.version - b.version)[0]!;
}

/** One unposted month's share: what is left to depreciate, spread over the months of life left. */
function share(method: DepreciationMethod, life: number, remaining: number, nbv: bigint, depreciable: bigint): bigint {
  if (remaining <= 1) return depreciable;
  const straight = depreciable / BigInt(remaining);
  if (method === 'straight_line') return straight;
  // Double the straight-line rate on what is left — or straight line, once that is more.
  const declining = (nbv * 2n) / BigInt(life);
  const amount = declining > straight ? declining : straight;
  return amount > depreciable ? depreciable : amount;
}

export function schedule(input: ScheduleInput): ScheduleRow[] {
  const start = monthOf(input.acquiredOn);
  const end = input.disposedOn ? monthOf(input.disposedOn) : null;
  const posted = new Map(input.postings.map((p) => [p.period, p]));
  const rows: ScheduleRow[] = [];
  let accumulated = 0n;
  // Generous: a policy can be at most 1,200 months long, and a change never shortens life below what is posted.
  for (let i = 0; i < 1200; i++) {
    const period = addMonths(start, i);
    // No depreciation in the month of disposal, or after.
    if (end !== null && period >= end) break;
    const policy = policyFor(input.policies, period);
    const impaired = input.impairments.filter((x) => monthOf(x.impairedOn) <= period).reduce((s, x) => s + x.amountMinor, 0n);
    const nbv = input.costMinor - accumulated - impaired;
    const done = posted.get(period);
    let amount: bigint;
    if (done) amount = done.amountMinor;
    else {
      const remaining = policy.usefulLifeMonths - i;
      const depreciable = nbv - policy.residualMinor;
      if (remaining <= 0 || depreciable <= 0n) {
        if (posted.size && [...posted.keys()].some((k) => k > period)) continue;
        break;
      }
      amount = share(policy.method, policy.usefulLifeMonths, remaining, nbv, depreciable);
      if (amount <= 0n) continue;
    }
    accumulated += amount;
    rows.push({
      period,
      policyVersion: done ? done.policyVersion : policy.version,
      amountMinor: amount,
      accumulatedMinor: accumulated,
      netBookValueMinor: nbv - amount,
      entryId: done?.entryId ?? null,
    });
  }
  return rows;
}
