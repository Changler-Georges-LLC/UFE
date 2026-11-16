/**
 * E27 / US-119 / FR-275: what an accrual-type item is. `accrual`: an expense incurred before its bill
 * arrives. `prepayment`: paid now, used up over months. `deferred_income`: received now, earned over months.
 */
export const ACCRUAL_KINDS = ['accrual', 'prepayment', 'deferred_income'] as const;
export type AccrualKind = (typeof ACCRUAL_KINDS)[number];

/**
 * Where an item stands. `releasing`: months still to post. `awaiting_receipt`: an accrual fully posted, its
 * bill not yet in. `settled`: the bill came in, or a prepayment or deferral is fully released.
 */
export const ACCRUAL_STATES = ['releasing', 'awaiting_receipt', 'settled'] as const;
export type AccrualState = (typeof ACCRUAL_STATES)[number];
