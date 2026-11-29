import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { type CalculableDomain, calculateRule, figureDifference, type FigureStanding, type RuleFigureInputs, ruleStanding } from '@ufe/shared';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { ruleFigures, ruleIncidents, ruleSets, type User } from '../db/schema';
import { SpacesService } from '../spaces/spaces.service';
import { containing } from './incident-view';
import { RulesService } from './rules.service';

export type FigureRow = typeof ruleFigures.$inferSelect;

export interface RuleFigureInput {
  domain: CalculableDomain;
  day: string;
  inputs: RuleFigureInputs;
}

export interface FigureLink {
  id: string;
  result: Record<string, string>;
  /** FR-222: new − old, figure by figure. */
  difference: Record<string, string>;
  /** Why it changed: the defect, as reported. */
  defect: string;
  incidentId: string;
  at: string;
  ruleSet: { id: string; version: number };
}

export interface RuleFigureView {
  id: string;
  domain: CalculableDomain;
  day: string;
  inputs: RuleFigureInputs;
  result: Record<string, string>;
  createdAt: string;
  /** How it stands today; only a `current` figure is one the person can still rely on without a note. */
  standing: FigureStanding;
  ruleSet: { id: string; version: number; title: string; signed: boolean };
  /** The recomputation that replaced it, if one did. */
  correctedBy: FigureLink | null;
  /** The figure this one replaced, if it is a correction. */
  corrects: FigureLink | null;
}

/**
 * E21 / US-103: the compliance figures a space has asked for — each drawn from the rule set in force
 * on its day, kept exactly as it was produced (FR-222), and labelled for what has happened since:
 * stale past the set's review date (AC-21.1), contained while a defect is handled (FR-223), corrected
 * with the difference shown once recomputed (AC-21.2).
 */
@Injectable()
export class RuleFiguresService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly rules: RulesService,
  ) {}

  async create(actor: User, spaceId: string, idempotencyKey: string, input: RuleFigureInput): Promise<RuleFigureView> {
    await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    const [replay] = await this.db.select().from(ruleFigures).where(and(eq(ruleFigures.spaceId, spaceId), eq(ruleFigures.idempotencyKey, idempotencyKey)));
    if (replay) return (await this.views([replay]))[0]!;
    if (input.domain !== 'itbis' && input.inputs.rate !== undefined) {
      throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'validation_failed', 'Only an ITBIS figure takes a rate.');
    }
    const set = await this.rules.forCalculation(input.domain, input.day);
    const inputs: RuleFigureInputs = input.domain === 'itbis' ? { amountMinor: input.inputs.amountMinor, rate: input.inputs.rate ?? 'general' } : { amountMinor: input.inputs.amountMinor };
    const [row] = await this.db
      .insert(ruleFigures)
      .values({
        spaceId,
        ruleSetId: set.id,
        domain: input.domain,
        day: input.day,
        inputs,
        result: calculateRule(input.domain, set.values, inputs),
        createdBy: actor.id,
        createdAt: this.clock.now(),
        idempotencyKey,
      })
      .returning();
    return (await this.views([row!]))[0]!;
  }

  async list(userId: string, spaceId: string): Promise<RuleFigureView[]> {
    await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const rows = await this.db.select().from(ruleFigures).where(eq(ruleFigures.spaceId, spaceId)).orderBy(desc(ruleFigures.createdAt), desc(ruleFigures.id));
    return this.views(rows);
  }

  async get(userId: string, spaceId: string, id: string): Promise<RuleFigureView> {
    await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const [row] = await this.db.select().from(ruleFigures).where(and(eq(ruleFigures.spaceId, spaceId), eq(ruleFigures.id, id)));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'rule_figure_not_found', 'No such figure.');
    return (await this.views([row]))[0]!;
  }

  /**
   * AC-21.3: a past figure reproduced from the exact rule set it was drawn from — superseded or not.
   * Nothing is stored; it says whether today's arithmetic still gives what was posted.
   */
  async replay(userId: string, spaceId: string, id: string): Promise<{ figure: RuleFigureView; reproduced: Record<string, string>; matches: boolean }> {
    const figure = await this.get(userId, spaceId, id);
    const set = await this.rules.forReplay(figure.ruleSet.id);
    const reproduced = calculateRule(figure.domain, set.values, figure.inputs);
    const matches = Object.keys(figure.result).every((k) => figure.result[k] === reproduced[k]) && Object.keys(reproduced).length === Object.keys(figure.result).length;
    return { figure, reproduced, matches };
  }

  async views(rows: FigureRow[]): Promise<RuleFigureView[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const linkedIds = rows.flatMap((r) => (r.correctsId ? [r.correctsId] : []));
    const successors = await this.db.select().from(ruleFigures).where(inArray(ruleFigures.correctsId, ids));
    const predecessors = linkedIds.length ? await this.db.select().from(ruleFigures).where(inArray(ruleFigures.id, linkedIds)) : [];
    const setIds = [...new Set([...rows, ...successors, ...predecessors].map((r) => r.ruleSetId))];
    const sets = await this.db.select().from(ruleSets).where(inArray(ruleSets.id, setIds));
    const setOf = new Map(sets.map((s) => [s.id, s]));
    const unsigned = new Map((await Promise.all(sets.filter((s) => s.status !== 'draft').map((s) => this.rules.read(s.id)))).map((v) => [v.id, v.unsignedFacts.length > 0]));
    const incidents = await this.db.select().from(ruleIncidents).where(inArray(ruleIncidents.ruleSetId, setIds));
    const incidentIds = [...new Set([...successors, ...rows].flatMap((r) => (r.incidentId ? [r.incidentId] : [])))];
    const defects = new Map((incidentIds.length ? await this.db.select({ id: ruleIncidents.id, defect: ruleIncidents.defect }).from(ruleIncidents).where(inArray(ruleIncidents.id, incidentIds)) : []).map((i) => [i.id, i.defect]));
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santo_Domingo' }).format(this.clock.now());
    const link = (from: FigureRow, to: FigureRow, via: FigureRow): FigureLink => ({
      id: via.id,
      result: via.result,
      difference: figureDifference(from.result, to.result),
      defect: defects.get(to.incidentId!) ?? '',
      incidentId: to.incidentId!,
      at: to.createdAt.toISOString(),
      ruleSet: { id: via.ruleSetId, version: setOf.get(via.ruleSetId)!.version },
    });
    return rows.map((r) => {
      const set = setOf.get(r.ruleSetId)!;
      const next = successors.find((s) => s.correctsId === r.id);
      const prev = r.correctsId ? predecessors.find((p) => p.id === r.correctsId) : undefined;
      const standing: FigureStanding = next
        ? 'corrected'
        : incidents.some((i) => i.ruleSetId === r.ruleSetId && containing(i))
          ? 'contained'
          : set.status !== 'active'
            ? 'historical'
            : ruleStanding(set, today) === 'review_due'
              ? 'stale'
              : 'current';
      return {
        id: r.id,
        domain: r.domain,
        day: r.day,
        inputs: r.inputs,
        result: r.result,
        createdAt: r.createdAt.toISOString(),
        standing,
        ruleSet: { id: set.id, version: set.version, title: set.title, signed: unsigned.get(set.id) === false },
        correctedBy: next ? link(r, next, next) : null,
        corrects: prev ? link(prev, r, prev) : null,
      };
    });
  }
}
