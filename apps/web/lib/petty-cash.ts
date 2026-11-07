import type { CashCountReason } from '@/lib/ledger';

/** US-049 / FR-099: a petty-cash fund — its float, what is in the box, and its last count. */
export const PETTY_CASH_MOVEMENT_KINDS = ['float', 'disbursement', 'top_up'] as const;
export type PettyCashMovementKind = (typeof PETTY_CASH_MOVEMENT_KINDS)[number];

export interface FundView {
  id: string;
  name: string;
  accountId: string;
  floatMinor: string;
  balanceMinor: string;
  spentSinceTopUpMinor: string;
  toRestoreMinor: string;
  lastCount: { date: string; expectedMinor: string; countedMinor: string; varianceMinor: string; reason: CashCountReason | null } | null;
}

export interface PettyCashMovementView {
  id: string;
  kind: PettyCashMovementKind;
  movedOn: string;
  /** Signed: into the box positive, out of it negative. */
  amountMinor: string;
  counterAccountId: string;
  description: string | null;
  entryId: string;
}
