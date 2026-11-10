/** E31 / US-131: review items, prepared closes and a professional's clients, as the API returns them. */
type Person = { id: string; email: string };

export interface ReviewItem {
  id: string;
  kind: 'flag' | 'document_request';
  target: { kind: 'month' | 'account' | 'entry'; id: string | null; month: string | null; label: string };
  note: string;
  raisedBy: Person;
  state: 'open' | 'answered' | 'withdrawn';
  answer: string | null;
  attachmentId: string | null;
  settledBy: Person | null;
  settledAt: string | null;
  createdAt: string;
  comments: { id: string; author: Person; body: string; createdAt: string }[];
  can: { comment: boolean; answer: boolean; withdraw: boolean };
}

export interface Preparation {
  id: string;
  month: string;
  preparedBy: Person;
  note: string | null;
  canClose: boolean;
  blockers: { kind: string }[];
  createdAt: string;
  closed: boolean;
}

export interface Client {
  spaceId: string;
  name: string | null;
  seatExpiresAt: string;
  openFlags: number;
  openRequests: number;
  answered: number;
  lastClosedMonth: string | null;
  latestPreparation: { month: string; closed: boolean } | null;
}

export const REVIEW_ERRORS = ['target_invalid', 'review_settled', 'not_raiser', 'attachment_not_requested', 'attachment_not_found', 'month_already_closed', 'account_not_found', 'entry_not_found', 'forbidden', 'validation_failed', 'generic'] as const;

/** Roles that may raise, answer and prepare — mirrors the API's matrix for what the page offers. */
export const MAY = {
  raise: ['owner', 'administrator', 'contributor', 'professional'],
  answer: ['owner', 'administrator', 'contributor'],
  prepare: ['owner', 'administrator', 'professional'],
  close: ['owner', 'administrator'],
} as const;
export const may = (what: keyof typeof MAY, role: string) => (MAY[what] as readonly string[]).includes(role);

/** The last complete months, newest first, for the months a close can be prepared for. */
export function recentMonths(today: string, count = 6): string[] {
  const [y, m] = today.split('-').map(Number) as [number, number];
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 2 - i, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  });
}
