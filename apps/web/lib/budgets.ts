export interface BudgetLine {
  categoryAccountId: string;
  budgetMinor: string;
  carriedInMinor: string;
  availableMinor: string;
  actualMinor: string;
  remainingMinor: string;
  /** FR-047: what this month's obligations in the category commit. */
  committedMinor: string;
  rollover: boolean;
}

export interface BudgetMonth {
  month: string;
  lines: BudgetLine[];
  unbudgeted: { categoryAccountId: string; actualMinor: string }[];
  totals: {
    budgetMinor: string;
    carriedInMinor: string;
    committedMinor: string;
    discretionaryMinor: string;
    actualMinor: string;
    remainingMinor: string;
    unbudgetedMinor: string;
  };
  committed: { connected: boolean };
}

/** `?mes=2026-10` on the page; anything else is the current month. */
export function monthFromParam(value: unknown, current: string): string {
  return typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value) ? value : current;
}

/** `YYYY-MM` plus `delta` months. */
export function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** How full a budget bar is, 0–100; an overspend fills it, a zero budget with spending too. */
export function usedPercent(actualMinor: string, availableMinor: string): number {
  const actual = BigInt(actualMinor);
  const available = BigInt(availableMinor);
  if (actual <= 0n) return 0;
  if (available <= 0n || actual >= available) return 100;
  return Number((actual * 1000n) / available) / 10;
}
