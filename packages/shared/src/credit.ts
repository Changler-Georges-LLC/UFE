/**
 * E25 / US-112: what a credit report says, recorded by the person — never verified by UFE, never
 * scored, never judged (FR-253, FR-254, FR-257). These are the words a report uses, nothing more.
 */
export const CREDIT_BUREAUS = ['transunion', 'datacredito', 'other'] as const;
export type CreditBureau = (typeof CREDIT_BUREAUS)[number];

export const CREDIT_ITEM_KINDS = ['credit_card', 'loan', 'mortgage', 'vehicle_loan', 'line_of_credit', 'other'] as const;
export type CreditItemKind = (typeof CREDIT_ITEM_KINDS)[number];

/** The status as the report states it — copied, not interpreted. */
export const CREDIT_ITEM_STATUSES = ['current', 'late', 'closed', 'in_collection', 'written_off', 'disputed'] as const;
export type CreditItemStatus = (typeof CREDIT_ITEM_STATUSES)[number];

/** FR-255, AC-25.2: how long a recorded report is kept; past it, it is not shown and is deleted. */
export const CREDIT_RETENTION_MONTHS = [6, 12, 24] as const;
export const DEFAULT_CREDIT_RETENTION_MONTHS = 12;

/**
 * FR-257, AC-25.3: what the platform never produces — no score, no approval verdict, no lender
 * recommendation. Checked against every word the product shows.
 */
export const FORBIDDEN_CREDIT_TERMS = [/\bpuntaje\b/i, /\bscore\b/i, /\bpuntuaci[oó]n\b/i, /pre-?aprobad/i, /pre-?approved/i, /\bte recomendamos (el|la|este|esta) (banco|prestamista)/i, /\bwe recommend (the|this) (bank|lender)/i];

/** US-113 / FR-256: what is wrong in a report, in the person's words — chosen, then explained. */
export const DISPUTE_CLAIMS = ['not_mine', 'wrong_balance', 'wrong_status', 'already_paid', 'duplicate', 'other'] as const;
export type DisputeClaim = (typeof DISPUTE_CLAIMS)[number];

/** A dispute's timeline: what was sent, what came back, what proves it, and how it ended. */
export const DISPUTE_EVENT_KINDS = ['opened', 'sent', 'received', 'evidence', 'note', 'outcome'] as const;
export type DisputeEventKind = (typeof DISPUTE_EVENT_KINDS)[number];
/** What a person adds by hand; `opened` and `outcome` come from opening and closing. */
export const DISPUTE_ADDABLE_KINDS = ['sent', 'received', 'note'] as const;
export type DisputeAddableKind = (typeof DISPUTE_ADDABLE_KINDS)[number];

export const DISPUTE_PARTIES = ['me', 'bureau', 'lender', 'other'] as const;
export type DisputeParty = (typeof DISPUTE_PARTIES)[number];

export const DISPUTE_OUTCOMES = ['corrected', 'partly_corrected', 'rejected', 'withdrawn'] as const;
export type DisputeOutcome = (typeof DISPUTE_OUTCOMES)[number];
