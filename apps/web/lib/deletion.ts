import type { RetainedItem } from '@ufe/shared';

/** US-068: the shapes the deletion routes answer with. */
export type SpaceKind = 'personal' | 'household' | 'business';

export interface SpaceToDelete {
  id: string;
  kind: SpaceKind;
  name: string | null;
  entries: number;
  documents: number;
  otherMembers: number;
}

export interface DeletionState {
  status: 'scheduled' | 'blocked' | 'cancelled' | 'completed';
  requestedAt: string;
  scheduledFor: string;
  blockedReason: string | null;
}

export interface AccountDeletionPreview {
  offerId: string;
  exportPath: string;
  state: DeletionState | null;
  delayDays: number;
  deletes: SpaceToDelete[];
  leaves: { id: string; kind: SpaceKind; name: string | null }[];
  blockers: SpaceToDelete[];
  retained: RetainedItem[];
  retentionYears: number;
}

export interface SpaceDeletionPreview {
  offerId: string;
  exportPath: string;
  space: SpaceToDelete;
  refusal: 'personal_space_not_deletable' | 'space_has_members' | null;
}

/** Every refusal the deletion routes give, so each has words (web test). */
export const DELETION_ERRORS = ['wrong_password', 'export_not_offered', 'owned_space_has_members', 'deletion_already_scheduled', 'space_has_members', 'personal_space_not_deletable', 'rate_limited'] as const;
