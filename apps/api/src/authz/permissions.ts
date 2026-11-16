import type { Role, SpaceKind } from '../db/schema';

/**
 * FR-008: the role matrix, in one place. Every check in the product asks this module; a second
 * permission mechanism anywhere else is a defect (E01 build note).
 */
export const ACTIONS = [
  'space.read',
  'space.members.read',
  'space.invite',
  'space.members.remove',
  'ledger.read',
  'ledger.post',
  'ledger.accounts',
  // US-054 / US-055: fixing a month's figures, and — rarer, owner only — undoing that (FR-110).
  'period.close',
  'period.reopen',
  // US-067 / FR-136: the audit trail is the owner's to read.
  'audit.read',
  // US-068 / FR-138: removing a space and everything in it is the owner's alone.
  'space.delete',
  // US-075: paying for a space's plan is its owner's decision.
  'space.billing',
  // US-104 / FR-227: letting an outside provider read into a space is for those who run it.
  'space.connections',
  // E31 / US-131 / FR-307: raising a flag or a document request, and commenting — review, never posting.
  'review.raise',
  // Answering what was raised is for whoever keeps the books.
  'review.answer',
  // Preparing a month's close for someone who may close it.
  'period.prepare',
] as const;
export type Action = (typeof ACTIONS)[number];

const MATRIX: Record<Role, readonly Action[]> = {
  owner: [
    'space.read',
    'space.members.read',
    'space.invite',
    'space.members.remove',
    'ledger.read',
    'ledger.post',
    'ledger.accounts',
    'period.close',
    'period.reopen',
    'audit.read',
    'space.delete',
    'space.billing',
    'space.connections',
    'review.raise',
    'review.answer',
    'period.prepare',
  ],
  administrator: [
    'space.read',
    'space.members.read',
    'space.invite',
    'space.members.remove',
    'ledger.read',
    'ledger.post',
    'ledger.accounts',
    'period.close',
    'space.connections',
    'review.raise',
    'review.answer',
    'period.prepare',
  ],
  contributor: ['space.read', 'ledger.read', 'ledger.post', 'review.raise', 'review.answer'],
  viewer: ['space.read', 'ledger.read'],
  // FR-307: a professional flags, comments, requests documents and prepares a close — but never posts,
  // answers its own requests, approves or closes.
  professional: ['space.read', 'ledger.read', 'review.raise', 'period.prepare'],
  // Support reads only what a user consents to share for a case; that path does not exist yet.
  support: [],
};

/**
 * E32 / FR-314 / AC-32.3: the assistant's own principal. It reads what the person asking may read, and
 * holds nothing that writes a financial object — no posting, no accounts, no close, no review answer.
 * Every assistant route asks this, besides the person's own role.
 */
export const ASSISTANT_ACTIONS: readonly Action[] = ['space.read', 'ledger.read'];
export function assistantMay(action: Action): boolean {
  return ASSISTANT_ACTIONS.includes(action);
}

export function can(role: Role, action: Action): boolean {
  return MATRIX[role].includes(action);
}

/** The roles each kind of space can hand out by invitation. */
const INVITABLE_BY_KIND: Record<SpaceKind, readonly Role[]> = {
  // A personal space is private to its owner (EDS 1.4): nobody is ever invited into it.
  personal: [],
  household: ['administrator', 'contributor', 'viewer'],
  // The professional seat exists only inside a business space (E31).
  business: ['administrator', 'contributor', 'viewer', 'professional'],
};

/**
 * What `inviter` may grant in a space of `kind`. Administrators can bring people in but cannot
 * create more administrators; only the owner can.
 */
export function invitableRoles(inviter: Role, kind: SpaceKind): Role[] {
  if (!can(inviter, 'space.invite')) return [];
  const roles = INVITABLE_BY_KIND[kind];
  return inviter === 'owner' ? [...roles] : roles.filter((r) => r !== 'administrator');
}

/**
 * FR-010: who may remove whom. Nobody removes the owner; administrators remove the roles they could
 * have invited, but not another administrator.
 */
export function canRemove(actor: Role, target: Role): boolean {
  if (!can(actor, 'space.members.remove') || target === 'owner') return false;
  return actor === 'owner' || target !== 'administrator';
}
