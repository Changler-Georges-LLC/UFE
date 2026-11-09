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
