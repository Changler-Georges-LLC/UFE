import type { MoneyKind } from '@/lib/ledger';

/** US-052: how an account counts in what a month carries forward. */
export const CARRY_GROUPS = ['money', 'owed_to_you', 'stock', 'cards', 'owed_by_you', 'equity'] as const;
export type CarryGroup = (typeof CARRY_GROUPS)[number];

export interface RolloverAccount {
  id: string;
  code: string;
  name: string | null;
  templateKey: string | null;
  type: 'asset' | 'liability' | 'equity';
  moneyKind: MoneyKind | null;
  group: CarryGroup;
  openingMinor: string;
  movementMinor: string;
  closingMinor: string;
}

export interface RolloverView {
  month: string;
  openingOn: string;
  closingOn: string;
  complete: boolean;
  nextMonth: string;
  accounts: RolloverAccount[];
  carry: { group: CarryGroup; openingMinor: string; closingMinor: string }[];
  position: { openingMinor: string; closingMinor: string };
  resultMinor: string;
}

/** The month before, as YYYY-MM. */
export function previousMonth(month: string): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

/** US-053 / FR-106, FR-107: a month on any day of it. */
export interface MonthSummary {
  month: string;
  asOf: string;
  complete: boolean;
  daysElapsed: number;
  daysInMonth: number;
  incomeMinor: string;
  spendingMinor: string;
  earnedMinor: string;
  savings: { movedInMinor: string; movedOutMinor: string; netMinor: string };
  debt: { openingMinor: string; closingMinor: string; changeMinor: string; borrowedMinor: string; repaidMinor: string };
  carry: RolloverView['carry'];
  position: RolloverView['position'];
  nextMonth: string;
}
