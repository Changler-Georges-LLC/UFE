import type { LedgerAccount } from '@/lib/ledger';
import { payFromAccounts } from '@/lib/spending';

/** US-035: what the household owes one member, and how it came about. */
export interface MemberBalance {
  userId: string;
  email: string;
  owedMinor: string;
  advances: { id: string; description: string; categoryAccountId: string; amountMinor: string; paidOn: string; entryId: string }[];
  reimbursements: { id: string; fromAccountId: string; amountMinor: string; settledOn: string; entryId: string }[];
}

/** The household pays a member back only from money the whole household shares (the API checks again). */
export function householdMoney(accounts: LedgerAccount[]): LedgerAccount[] {
  return payFromAccounts(accounts).filter((a) => a.visibility === 'space');
}
