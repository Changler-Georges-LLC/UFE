export type AgreementDirection = 'i_owe' | 'owed_to_me';

export interface AgreementView {
  id: string;
  direction: AgreementDirection;
  counterparty: string;
  accountId: string;
  amountMinor: string;
  outstandingMinor: string;
  startedOn: string;
  promisedOn: string;
  promiseChanges: number;
  state: 'open' | 'overdue' | 'settled';
  note: string | null;
  settlements: { id: string; settledOn: string; amountMinor: string; moneyAccountId: string; entryId: string; reversalEntryId: string | null }[];
  createdAt: string;
}

export interface AgreementDue {
  id: string;
  direction: AgreementDirection;
  counterparty: string;
  promisedOn: string;
  outstandingMinor: string;
  overdue: boolean;
}

/** Splits agreements into the two lists the page shows, settled ones last in each. */
export function byDirection(list: AgreementView[]): { iOwe: AgreementView[]; owedToMe: AgreementView[] } {
  const order = (a: AgreementView, b: AgreementView) => Number(a.state === 'settled') - Number(b.state === 'settled') || a.promisedOn.localeCompare(b.promisedOn);
  return {
    iOwe: list.filter((a) => a.direction === 'i_owe').sort(order),
    owedToMe: list.filter((a) => a.direction === 'owed_to_me').sort(order),
  };
}
