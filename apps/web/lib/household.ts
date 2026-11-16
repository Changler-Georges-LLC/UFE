import type { LedgerAccount } from '@/lib/ledger';
import { payFromAccounts } from '@/lib/spending';

/** US-035: what the household owes one member, and how it came about. */
export interface MemberBalance {
  userId: string;
  email: string;
  /** US-040: no longer a member; what is owed stays. */
  former?: boolean;
  owedMinor: string;
  advances: { id: string; description: string; categoryAccountId: string; amountMinor: string; paidOn: string; entryId: string }[];
  reimbursements: { id: string; fromAccountId: string; amountMinor: string; settledOn: string; entryId: string }[];
}

/** The household pays a member back only from money the whole household shares (the API checks again). */
export function householdMoney(accounts: LedgerAccount[]): LedgerAccount[] {
  return payFromAccounts(accounts).filter((a) => a.visibility === 'space');
}

/** US-036: a month of what members put into the household — never its income. */
export interface ContributionMonth {
  month: string;
  totalMinor: string;
  members: { userId: string; email: string; former?: boolean; monthMinor: string; allTimeMinor: string }[];
  contributions: {
    id: string;
    memberUserId: string;
    email: string;
    toAccountId: string;
    fromAccountId: string | null;
    amountMinor: string;
    contributedOn: string;
    note: string | null;
  }[];
}

/** One's own household-wide money accounts: what a contribution may come from inside the books. */
export function ownSharedMoney(accounts: LedgerAccount[], userId: string): LedgerAccount[] {
  return householdMoney(accounts).filter((a) => a.ownerUserId === userId && a.moneyKind !== 'credit_card');
}
