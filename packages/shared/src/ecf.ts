/**
 * E19: the electronic fiscal document (e-CF) as UFE owns it — a state machine, not a partner's object.
 * FR-197: a document is in exactly one of six states. The arrows are the only moves (AC-19.1); accepted
 * ends it except through a new corrective document (FR-199), and a rejection never returns the same
 * document to draft — a new draft is made (FR-208).
 */
export const ECF_STATES = ['draft', 'signed', 'submitted', 'accepted', 'rejected', 'contingent'] as const;
export type EcfState = (typeof ECF_STATES)[number];

export const ECF_NEXT: Record<EcfState, readonly EcfState[]> = {
  draft: ['signed'],
  signed: ['submitted'],
  // The partner's answer; contingent when the authority could not be reached and the rules allow it.
  submitted: ['accepted', 'rejected', 'contingent'],
  // A contingent document is queued and sent again; the answer then lands.
  contingent: ['accepted', 'rejected'],
  accepted: [],
  rejected: [],
};

export function canTransition(from: EcfState | null, to: EcfState): boolean {
  return from === null ? to === 'draft' : ECF_NEXT[from].includes(to);
}

/** The e-CF types a sale may be issued as: the electronic twins of the NCF types a sale carries. */
export const ECF_SALE_TYPES = ['31', '32', '44', '45', '46'] as const;
export type EcfSaleType = (typeof ECF_SALE_TYPES)[number];

/** Types that name the buyer by RNC or cédula on every document (credit, special regime, government). */
export const ECF_TYPES_NEEDING_BUYER: readonly EcfSaleType[] = ['31', '44', '45'];

/** FR-200: one submission attempt's idempotency key — the document and the attempt, nothing else. */
export function submissionKey(documentId: string, attempt: number): string {
  return `${documentId}:${attempt}`;
}

/**
 * FR-203: the rejection codes UFE can explain. A code not listed here is never mapped to a guess: the
 * document is flagged for review and the partner's own words are shown as they came. The list stays
 * empty until the contracted partner's published codes are read (B-02) — nothing is filled from memory.
 */
export const ECF_KNOWN_REJECTION_CODES: readonly string[] = [];

export function isKnownRejection(code: string): boolean {
  return ECF_KNOWN_REJECTION_CODES.includes(code);
}

/** FR-202: the contingency rule set's values — whether it is allowed, and for which e-CF types. */
export interface EcfContingencyValues {
  permitted: boolean;
  types: string[];
}

/** Why a document may not be issued in contingency right now. */
export type ContingencyRefusal = 'no_rule_set' | 'rule_set_not_current' | 'not_permitted' | 'type_not_permitted';
