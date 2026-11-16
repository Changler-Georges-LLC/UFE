import type { AgreementDue } from './informal';
import type { DueInstance } from './obligations';
export type Horizon = 'now' | 'month' | 'all';
export type ComponentKey = 'cash' | 'banks' | 'receivables' | 'commitments' | 'holds';
export type ExclusionKey = 'savings' | 'credit_cards' | 'archived' | 'expected_income';

export interface ComponentAccount {
  id: string;
  templateKey: string | null;
  name: string | null;
  moneyKind: string | null;
  balanceMinor: string;
}

export interface HoldView {
  id: string;
  name: string;
  amountMinor: string;
  expiresOn: string;
  accountId: string | null;
  active: boolean;
  releasedAt: string | null;
}

export interface AvailableMoney {
  horizon: Horizon;
  currency: string;
  asOf: string;
  through: string | null;
  totalMinor: string;
  components: {
    key: ComponentKey;
    sign: 1 | -1;
    amountMinor: string;
    connected: boolean;
    accounts?: ComponentAccount[];
    holds?: HoldView[];
    /** US-023: the obligations behind `commitments`, still owed and due within the horizon. */
    obligations?: DueInstance[];
    /** US-026: people behind `receivables` (they owe you) or `commitments` (you owe them). */
    agreements?: AgreementDue[];
  /** US-044: a business's open supplier bills behind `commitments`. */
  bills?: { id: string; reference: string | null; supplierName: string; dueOn: string; outstandingMinor: string }[];
  /** US-041: a business's open invoices behind `receivables`. */
  invoices?: { id: string; reference: string; customerName: string | null; dueOn: string; outstandingMinor: string }[];
  }[];
  excluded: { key: ExclusionKey; amountMinor: string; accounts: ComponentAccount[] }[];
  coverage: { includedAccounts: number; activeHolds: number };
  confidence: { level: 'complete' | 'partial'; reasons: string[] };
}

/** The URL speaks Spanish; the API speaks English. */
export const HORIZON_PARAM: Record<Horizon, string> = { now: 'ahora', month: 'mes', all: 'todo' };

export function horizonFromParam(value: unknown): Horizon {
  const entry = Object.entries(HORIZON_PARAM).find(([, param]) => param === value);
  return (entry?.[0] as Horizon | undefined) ?? 'month';
}

/**
 * FR-035: the exclusions worth telling a person about are the ones holding money. Expected income
 * is always named, because forgetting it is the mistake this figure exists to prevent.
 */
export function statedExclusions(money: AvailableMoney): ExclusionKey[] {
  return money.excluded.filter((e) => e.key === 'expected_income' || e.amountMinor !== '0').map((e) => e.key);
}
