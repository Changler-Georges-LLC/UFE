import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { calculateRule, ruleCovers } from '@ufe/shared';
import { and, desc, eq, inArray, isNull, notInArray } from 'drizzle-orm';
import { can } from '../authz/permissions';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { memberships, ruleFigures, ruleIncidents, ruleSets } from '../db/schema';
import { NotificationsService } from '../notifications/notifications.service';
import type { FigureRow } from './rule-figures.service';
import { type IncidentRow, incidentView, type IncidentView } from './incident-view';
import { RulesService } from './rules.service';

/**
 * E21 / US-103 / FR-223, FR-224, AC-21.2: the remediation protocol for a wrong rule, each step a call
 * and each recorded once. Opening an incident contains the rule set without a release; assessing it
 * counts what it touched; notifying tells everyone who can see an affected figure; correcting
 * recomputes those figures under the corrected set — new rows beside the old, never an edit — and
 * the review closes it with the record of what happened.
 */
@Injectable()
export class RuleIncidentsService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly rules: RulesService,
    private readonly notifications: NotificationsService,
  ) {}

  async all(): Promise<IncidentView[]> {
    const now = this.clock.now();
    return (await this.db.select().from(ruleIncidents).orderBy(desc(ruleIncidents.openedAt))).map((i) => incidentView(i, now));
  }

  /** Contain: from this moment the set makes no new figure, and its figures read as contained. */
  async open(ruleSetId: string, defect: string): Promise<IncidentView> {
    const set = await this.rules.read(ruleSetId);
    if (set.incidents.some((i) => !i.closed)) throw new AppError(HttpStatus.CONFLICT, 'incident_open', 'A defect in this rule set is already being handled; add to that one.');
    const [row] = await this.db.insert(ruleIncidents).values({ ruleSetId, defect: defect.trim(), openedAt: this.clock.now() }).returning();
    return incidentView(row!, this.clock.now());
  }

  /** Assess, within 24 hours: is it a defect, and how many figures and spaces does it reach? */
  async assess(id: string, input: { assessment: string; confirmed: boolean }): Promise<IncidentView> {
    const i = await this.byId(id);
    if (i.assessedAt) throw stepDone('assessed');
    const affected = await this.affected(i.ruleSetId);
    return this.save(id, {
      assessedAt: this.clock.now(),
      assessment: input.assessment.trim(),
      confirmed: input.confirmed,
      affectedFigures: input.confirmed ? affected.length : 0,
      affectedSpaces: input.confirmed ? new Set(affected.map((f) => f.spaceId)).size : 0,
    });
  }

  /** Notify, within 48 hours: everyone who can read an affected figure hears of it, once. */
  async notify(id: string): Promise<IncidentView> {
    const i = await this.byId(id);
    if (!i.assessedAt) throw outOfOrder('assessed');
    if (i.confirmed === false) throw noDefect();
    if (i.notifiedAt) throw stepDone('notified');
    const set = await this.rules.read(i.ruleSetId);
    const affected = await this.affected(i.ruleSetId);
    const people = await this.tell(affected, (spaceId, count) => ({
      eventKey: `rule_defect:${i.id}:${spaceId}`,
      kind: 'rule_defect' as const,
      details: { domain: set.domain, version: String(set.version), count: String(count) },
    }));
    return this.save(id, { notifiedAt: this.clock.now(), notifiedPeople: people });
  }

  /**
   * Correct, within 5 days, by recomputation (AC-21.2): every affected figure is computed again from its
   * own inputs under the corrected set, as a new figure that corrects the old one. The defective set must
   * be out of force first — superseded by the correction, or withdrawn — so it cannot calculate again.
   */
  async correct(id: string, correctionSetId: string): Promise<IncidentView> {
    const i = await this.byId(id);
    if (!i.notifiedAt) throw outOfOrder('notified');
    if (i.correctedAt) throw stepDone('corrected');
    const [defective] = await this.db.select().from(ruleSets).where(eq(ruleSets.id, i.ruleSetId));
    if (defective!.status === 'active') {
      throw new AppError(HttpStatus.CONFLICT, 'rule_set_still_in_force', 'Put the corrected version in force (or withdraw this one) before recomputing.');
    }
    const correction = await this.rules.read(correctionSetId);
    if (correction.id === defective!.id || correction.domain !== defective!.domain || correction.standing !== 'current' || correction.contained) {
      throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'correction_set_invalid', 'Recompute under a current rule set of the same domain.', { correctionSetId });
    }
    const affected = await this.affected(i.ruleSetId);
    const uncovered = [...new Set(affected.filter((f) => !ruleCovers(correction, f.day)).map((f) => f.day))];
    if (uncovered.length > 0) {
      throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'correction_does_not_cover', 'The corrected rule set does not cover every affected day.', { days: uncovered.sort() });
    }
    const now = this.clock.now();
    await this.db.transaction(async (tx) => {
      if (affected.length > 0) {
        await tx.insert(ruleFigures).values(
          affected.map((f) => ({
            spaceId: f.spaceId,
            ruleSetId: correction.id,
            domain: f.domain,
            day: f.day,
            inputs: f.inputs,
            result: calculateRule(f.domain, correction.values, f.inputs),
            createdBy: null,
            createdAt: now,
            idempotencyKey: null,
            correctsId: f.id,
            incidentId: i.id,
          })),
        );
      }
      await tx.update(ruleIncidents).set({ correctedAt: now, correctionSetId: correction.id, correctedFigures: affected.length }).where(eq(ruleIncidents.id, id));
    });
    await this.tell(affected, (spaceId, count) => ({
      eventKey: `rule_corrected:${i.id}:${spaceId}`,
      kind: 'rule_corrected' as const,
      details: { domain: correction.domain, version: String(correction.version), count: String(count) },
    }));
    return incidentView(await this.byId(id), this.clock.now());
  }

  /** Record and review: what happened, why, and what changes — and with that the incident closes. */
  async review(id: string, review: string): Promise<IncidentView> {
    const i = await this.byId(id);
    if (!i.assessedAt) throw outOfOrder('assessed');
    if (i.confirmed && !i.correctedAt) throw outOfOrder('corrected');
    if (i.reviewedAt) throw stepDone('reviewed');
    return this.save(id, { reviewedAt: this.clock.now(), review: review.trim() });
  }

  /** The figures drawn from the set that no correction has replaced yet. */
  private async affected(ruleSetId: string): Promise<FigureRow[]> {
    const all = await this.db.select().from(ruleFigures).where(eq(ruleFigures.ruleSetId, ruleSetId));
    if (all.length === 0) return [];
    const replaced = await this.db.select({ id: ruleFigures.correctsId }).from(ruleFigures).where(inArray(ruleFigures.correctsId, all.map((f) => f.id)));
    const gone = new Set(replaced.map((r) => r.id));
    return all.filter((f) => !gone.has(f.id));
  }

  /** One notice per person per affected space; returns how many people were told. */
  private async tell(
    affected: FigureRow[],
    notice: (spaceId: string, count: number) => { eventKey: string; kind: 'rule_defect' | 'rule_corrected'; details: Record<string, string> },
  ): Promise<number> {
    const bySpace = new Map<string, number>();
    for (const f of affected) bySpace.set(f.spaceId, (bySpace.get(f.spaceId) ?? 0) + 1);
    if (bySpace.size === 0) return 0;
    const members = await this.db
      .select({ spaceId: memberships.spaceId, userId: memberships.userId, role: memberships.role })
      .from(memberships)
      .where(and(inArray(memberships.spaceId, [...bySpace.keys()]), eq(memberships.status, 'active'), isNull(memberships.removedAt), notInArray(memberships.role, ['support'])));
    const told = new Set<string>();
    for (const m of members) {
      if (!can(m.role, 'ledger.read')) continue;
      const n = notice(m.spaceId, bySpace.get(m.spaceId)!);
      await this.notifications.notify({ userId: m.userId, spaceId: m.spaceId, href: '/cifras', ...n });
      told.add(m.userId);
    }
    return told.size;
  }

  private async save(id: string, patch: Partial<IncidentRow>): Promise<IncidentView> {
    const [row] = await this.db.update(ruleIncidents).set(patch).where(eq(ruleIncidents.id, id)).returning();
    return incidentView(row!, this.clock.now());
  }

  private async byId(id: string): Promise<IncidentRow> {
    const [row] = await this.db.select().from(ruleIncidents).where(eq(ruleIncidents.id, id));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'incident_not_found', 'No such incident.');
    return row;
  }
}

function stepDone(step: string): AppError {
  return new AppError(HttpStatus.CONFLICT, 'incident_step_done', 'That step is already recorded; a recorded step does not change.', { step });
}

function outOfOrder(needs: string): AppError {
  return new AppError(HttpStatus.CONFLICT, 'incident_out_of_order', 'The protocol runs in order: contain, assess, notify, correct, review.', { needs });
}

function noDefect(): AppError {
  return new AppError(HttpStatus.CONFLICT, 'incident_not_confirmed', 'The assessment found no defect: there is nothing to tell or correct, only the review.');
}
