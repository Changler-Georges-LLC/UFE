import { INCIDENT_DEADLINE_HOURS, type IncidentStep } from '@ufe/shared';
import type { ruleIncidents } from '../db/schema';

export type IncidentRow = typeof ruleIncidents.$inferSelect;

export interface IncidentView {
  id: string;
  ruleSetId: string;
  defect: string;
  openedAt: string;
  /** The last step recorded. `contained` is the first, taken the moment the incident opens. */
  step: IncidentStep;
  /** Closed once reviewed; until then the rule set is contained unless the assessment found no defect. */
  closed: boolean;
  /** Whether the rule set is held back from new figures because of it (FR-223). */
  containing: boolean;
  deadlines: { assessBy: string; notifyBy: string; correctBy: string };
  assessed: { at: string; assessment: string; confirmed: boolean; affectedFigures: number; affectedSpaces: number } | null;
  notified: { at: string; people: number } | null;
  corrected: { at: string; correctionSetId: string; figures: number } | null;
  reviewed: { at: string; review: string } | null;
  /** FR-224: the steps that were, or are now, later than the protocol allows. */
  late: ('assessed' | 'notified' | 'corrected')[];
}

const HOUR = 3_600_000;

export function containing(i: Pick<IncidentRow, 'reviewedAt' | 'confirmed'>): boolean {
  return i.reviewedAt === null && i.confirmed !== false;
}

export function incidentView(i: IncidentRow, now: Date): IncidentView {
  const due = (h: number) => new Date(i.openedAt.getTime() + h * HOUR);
  const deadlines = { assessed: due(INCIDENT_DEADLINE_HOURS.assessed), notified: due(INCIDENT_DEADLINE_HOURS.notified), corrected: due(INCIDENT_DEADLINE_HOURS.corrected) };
  // A step that does not apply — nothing to tell or correct when there was no defect — is never late.
  const applies = { assessed: true, notified: i.confirmed !== false, corrected: i.confirmed !== false };
  const done = { assessed: i.assessedAt, notified: i.notifiedAt, corrected: i.correctedAt };
  const late = (['assessed', 'notified', 'corrected'] as const).filter((s) => applies[s] && (done[s] ? done[s]! > deadlines[s] : i.reviewedAt === null && now > deadlines[s]));
  const step: IncidentStep = i.reviewedAt ? 'reviewed' : i.correctedAt ? 'corrected' : i.notifiedAt ? 'notified' : i.assessedAt ? 'assessed' : 'contained';
  return {
    id: i.id,
    ruleSetId: i.ruleSetId,
    defect: i.defect,
    openedAt: i.openedAt.toISOString(),
    step,
    closed: i.reviewedAt !== null,
    containing: containing(i),
    deadlines: { assessBy: deadlines.assessed.toISOString(), notifyBy: deadlines.notified.toISOString(), correctBy: deadlines.corrected.toISOString() },
    assessed:
      i.assessedAt && i.assessment !== null && i.confirmed !== null
        ? { at: i.assessedAt.toISOString(), assessment: i.assessment, confirmed: i.confirmed, affectedFigures: i.affectedFigures ?? 0, affectedSpaces: i.affectedSpaces ?? 0 }
        : null,
    notified: i.notifiedAt ? { at: i.notifiedAt.toISOString(), people: i.notifiedPeople ?? 0 } : null,
    corrected: i.correctedAt && i.correctionSetId ? { at: i.correctedAt.toISOString(), correctionSetId: i.correctionSetId, figures: i.correctedFigures ?? 0 } : null,
    reviewed: i.reviewedAt && i.review ? { at: i.reviewedAt.toISOString(), review: i.review } : null,
    late,
  };
}
