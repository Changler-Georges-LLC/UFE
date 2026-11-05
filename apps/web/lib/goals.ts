import type { LedgerAccount } from '@/lib/ledger';
import { payFromAccounts } from '@/lib/spending';

export type GoalStatus = 'active' | 'paused' | 'achieved' | 'abandoned';
export type GoalAction = 'pause' | 'resume' | 'achieve' | 'abandon' | 'reopen';
export type GoalEventKind = 'created' | 'edited' | 'paused' | 'resumed' | 'achieved' | 'abandoned' | 'reopened';

export interface GoalView {
  id: string;
  name: string;
  targetMinor: string;
  targetDate: string;
  linkedAccountId: string | null;
  status: GoalStatus;
  note: string | null;
  monthsLeft: number;
  pastDate: boolean;
  /** FR-060: the linked account's balance against the target; null with no account. */
  progress: { savedMinor: string; remainingMinor: string; percent: number; reached: boolean } | null;
  /** FR-061: the even monthly amount that still reaches the target on time. */
  setAside: { monthlyMinor: string; months: number } | null;
  history: { kind: GoalEventKind; reason: string | null; changes: Record<string, [unknown, unknown]> | null; at: string }[];
  createdAt: string;
}

/** What each status lets the person do next — the same rules the API enforces. */
export const ACTIONS: Record<GoalStatus, GoalAction[]> = {
  active: ['pause', 'achieve', 'abandon'],
  paused: ['resume', 'achieve', 'abandon'],
  achieved: ['reopen'],
  abandoned: ['reopen'],
};

/** Accounts where money is kept — not cards — that a goal can be tied to. */
export function linkableAccounts(accounts: LedgerAccount[]): LedgerAccount[] {
  return payFromAccounts(accounts).filter((a) => a.moneyKind !== 'credit_card');
}
