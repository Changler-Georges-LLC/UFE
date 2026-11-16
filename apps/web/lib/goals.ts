import type { LedgerAccount } from '@/lib/ledger';
import { payFromAccounts } from '@/lib/spending';

export type GoalStatus = 'active' | 'paused' | 'achieved' | 'abandoned';
export type GoalAction = 'pause' | 'resume' | 'achieve' | 'abandon' | 'reopen';
export type GoalEventKind = 'created' | 'edited' | 'paused' | 'resumed' | 'achieved' | 'abandoned' | 'reopened';

export type GoalKind = 'custom' | 'emergency_fund';
export type Cadence = 'monthly' | 'twice_monthly' | 'biweekly' | 'yearly';

/** US-030: what the space commits to in an average month, line by line. */
export interface Commitments {
  monthlyMinor: string;
  lines: { obligationId: string; payee: string; kind: string; cadence: Cadence; amountMinor: string; monthlyMinor: string }[];
}

export interface GoalView {
  id: string;
  name: string;
  kind: GoalKind;
  months: number | null;
  /** AC-06.2: months × monthly commitments, and the lines behind them. */
  derivation: (Commitments & { months: number }) | null;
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

/** The amount an emergency fund of `months` would aim at — the same multiplication the API makes. */
export function emergencyTarget(months: number, monthlyMinor: string): string {
  return (BigInt(months) * BigInt(monthlyMinor)).toString();
}

/** An open emergency fund in the list, if any: a space keeps one at a time. */
export function openEmergencyFund(list: GoalView[]): GoalView | undefined {
  return list.find((g) => g.kind === 'emergency_fund' && (g.status === 'active' || g.status === 'paused'));
}
