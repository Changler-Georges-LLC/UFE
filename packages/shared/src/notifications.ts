/** US-083: what a notification can be about. `digest` is the weekly bundle of US-084. */
export const NOTIFICATION_KINDS = ['obligation_due', 'promise_due', 'document_expiring', 'trial_ending', 'charge_failed', 'member_joined', 'policy_renewing', 'review_raised', 'rule_defect', 'rule_corrected', 'digest'] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

/** US-084 / FR-171: what a person chooses about, per space. */
export const NOTIFICATION_CATEGORIES = ['due', 'documents', 'plan', 'members', 'rules'] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

export const CATEGORY_OF: Record<Exclude<NotificationKind, 'digest'>, NotificationCategory> = {
  obligation_due: 'due',
  promise_due: 'due',
  document_expiring: 'documents',
  trial_ending: 'plan',
  charge_failed: 'plan',
  member_joined: 'members',
  // US-114: a policy about to end is, like a document, something that expires.
  policy_renewing: 'documents',
  // E31 / US-131: someone reviewing the books flagged something or asked for a document.
  review_raised: 'members',
  // E21 / US-103: a rule a figure was drawn from was wrong, and then the figure was recomputed.
  rule_defect: 'rules',
  rule_corrected: 'rules',
};

/** Right away; held for the weekly digest; or not at all. */
export const DELIVERY_MODES = ['instant', 'digest', 'off'] as const;
export type DeliveryMode = (typeof DELIVERY_MODES)[number];

/**
 * Some notices cannot be turned off, only moved into the digest: losing a plan, or a charge that did
 * not go through, is money and access — a person always hears of it. So is a figure of theirs that
 * was drawn from a wrong rule (AC-21.2).
 */
export const CANNOT_TURN_OFF: readonly NotificationCategory[] = ['plan', 'rules'];

/** A personal space has no one else in it: there is nobody to join. */
export function categoriesFor(spaceKind: 'personal' | 'household' | 'business'): NotificationCategory[] {
  return NOTIFICATION_CATEGORIES.filter((c) => !(c === 'members' && spaceKind === 'personal'));
}

/** The digest goes out on Mondays (Dominican time), with what was held the week before. */
export const DIGEST_WEEKDAY = 1;
