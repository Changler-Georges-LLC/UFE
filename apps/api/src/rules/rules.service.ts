import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { RULE_DOMAIN_KEYS, ruleCovers, type RuleDomain, type RuleSetStatus, type RuleStanding, ruleStanding, type SourceConfidence, uncitedKeys } from '@ufe/shared';
import { and, asc, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { ruleSets, ruleSources } from '../db/schema';

const TZ = 'America/Santo_Domingo';

export interface RuleSetInput {
  domain: RuleDomain;
  title: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  values: Record<string, unknown>;
  limitations: string;
  reviewDueOn: string;
}

export interface RuleSourceInput {
  factKey: string;
  fact: string;
  authority: string;
  documentRef: string;
  url: string | null;
  retrievedOn: string;
  confidence: SourceConfidence;
}

export interface RuleSourceView extends RuleSourceInput {
  id: string;
  reviewerName: string | null;
}

export interface RuleSetView {
  id: string;
  domain: RuleDomain;
  version: number;
  title: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  values: Record<string, unknown>;
  limitations: string;
  status: RuleSetStatus;
  /** What it can be used for today: only `current` may produce a new figure. */
  standing: RuleStanding;
  /** FR-219: who checked it. Null until a professional signs (US-102). */
  reviewer: { name: string; reviewedOn: string } | null;
  reviewDueOn: string;
  activatedAt: string | null;
  supersededBy: string | null;
  withdrawn: { at: string; reason: string } | null;
  sources: RuleSourceView[];
}

type SetRow = typeof ruleSets.$inferSelect;
type SourceRow = typeof ruleSources.$inferSelect;

/**
 * E21 / US-101: the register every compliance figure is drawn from. Each figure in a rule set is
 * cited by a source row (FR-221); a set in force is never edited, only superseded by a new version
 * (FR-225) or withdrawn for good (FR-226); past its review date it refuses new calculations (FR-220).
 */
@Injectable()
export class RulesService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
  ) {}

  /** Every rule set that has been in force, newest version first within each domain. */
  async list(domain?: RuleDomain): Promise<RuleSetView[]> {
    const rows = await this.db
      .select()
      .from(ruleSets)
      .where(and(ne(ruleSets.status, 'draft'), domain ? eq(ruleSets.domain, domain) : undefined))
      .orderBy(asc(ruleSets.domain), desc(ruleSets.effectiveFrom), desc(ruleSets.version));
    return this.views(rows);
  }

  async read(id: string): Promise<RuleSetView> {
    const row = await this.byId(id);
    if (row.status === 'draft') throw notFound();
    return (await this.views([row]))[0]!;
  }

  /**
   * What any calculation must call first: the active rule set covering the day. AC-21.1: past its
   * review date it refuses, and the caller labels what it already showed as stale.
   */
  async forCalculation(domain: RuleDomain, day: string): Promise<RuleSetView> {
    const rows = await this.db.select().from(ruleSets).where(and(eq(ruleSets.domain, domain), eq(ruleSets.status, 'active')));
    const row = rows.find((r) => ruleCovers(r, day));
    if (!row) throw new AppError(HttpStatus.CONFLICT, 'rule_set_missing', 'No rule set in force covers that day, so it cannot be calculated.', { domain, day });
    const view = (await this.views([row]))[0]!;
    if (view.standing === 'review_due') {
      throw new AppError(HttpStatus.CONFLICT, 'rule_set_review_due', 'The rule set is past its review date; it calculates again once it is reviewed.', { domain, ruleSetId: row.id, reviewDueOn: row.reviewDueOn });
    }
    return view;
  }

  /**
   * FR-225 / AC-21.3: the exact rule set a past figure was produced with, to reproduce it. A
   * superseded or withdrawn set is returned as it was; its standing says it makes no new figure.
   */
  async forReplay(id: string): Promise<RuleSetView> {
    return this.read(id);
  }

  // ---- The rule editors' side, behind the internal token -------------------------------------------

  async all(): Promise<RuleSetView[]> {
    return this.views(await this.db.select().from(ruleSets).orderBy(asc(ruleSets.domain), desc(ruleSets.version)));
  }

  /** A new draft: the next version of its domain. A set in force is never edited. */
  async draft(input: RuleSetInput): Promise<RuleSetView> {
    this.checkShape(input);
    const next = Number(((await this.db.execute(sql`select coalesce(max(version), 0) + 1 as n from rule_sets where domain = ${input.domain}`)).rows[0] as { n: number | string }).n);
    const [row] = await this.db
      .insert(ruleSets)
      .values({ ...input, version: next, status: 'draft', createdAt: this.clock.now() })
      .returning();
    return (await this.views([row!]))[0]!;
  }

  /** FR-221: one cited fact for one of the draft's figures. */
  async addSource(id: string, input: RuleSourceInput): Promise<RuleSetView> {
    const set = await this.byId(id);
    this.requireDraft(set);
    if (!(input.factKey in set.values)) throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'unknown_fact', 'A source cites one of the rule set’s figures.', { factKey: input.factKey });
    await this.db.insert(ruleSources).values({ ...input, ruleSetId: id, createdAt: this.clock.now() });
    return (await this.views([set]))[0]!;
  }

  /**
   * AC-21.5: a figure with no source is never put in force. Activating a version supersedes the
   * active versions of its domain whose dates it overlaps (FR-225).
   */
  async activate(id: string): Promise<RuleSetView> {
    const set = await this.byId(id);
    this.requireDraft(set);
    const cited = await this.db.select({ k: ruleSources.factKey }).from(ruleSources).where(eq(ruleSources.ruleSetId, id));
    const uncited = uncitedKeys(set.domain, set.values, cited.map((c) => c.k));
    if (uncited.length > 0) throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'rule_uncited', 'Every figure needs a source before the rule set is put in force.', { uncited });
    const now = this.clock.now();
    const active = await this.db.select().from(ruleSets).where(and(eq(ruleSets.domain, set.domain), eq(ruleSets.status, 'active')));
    const replaced = active.filter((r) => overlaps(r, set)).map((r) => r.id);
    await this.db.transaction(async (tx) => {
      await tx.update(ruleSets).set({ status: 'active', activatedAt: now }).where(eq(ruleSets.id, id));
      if (replaced.length > 0) await tx.update(ruleSets).set({ status: 'superseded', supersededAt: now, supersededBy: id }).where(inArray(ruleSets.id, replaced));
    });
    return (await this.views([await this.byId(id)]))[0]!;
  }

  /** FR-226 / AC-21.4: withdrawal is permanent; a withdrawn version is never put back in force. */
  async withdraw(id: string, reason: string): Promise<RuleSetView> {
    const set = await this.byId(id);
    if (set.status === 'withdrawn') throw withdrawn();
    if (set.status === 'draft') throw new AppError(HttpStatus.CONFLICT, 'rule_set_draft', 'A draft was never in force; it is simply not activated.');
    await this.db.update(ruleSets).set({ status: 'withdrawn', withdrawnAt: this.clock.now(), withdrawnReason: reason }).where(eq(ruleSets.id, id));
    return (await this.views([await this.byId(id)]))[0]!;
  }

  private checkShape(input: RuleSetInput): void {
    const allowed = new Set(RULE_DOMAIN_KEYS[input.domain]);
    const unknown = Object.keys(input.values).filter((k) => !allowed.has(k));
    if (unknown.length > 0) throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'unknown_fact', 'The rule set holds a figure its domain does not have.', { unknown });
    if (input.effectiveTo !== null && input.effectiveTo < input.effectiveFrom) throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'validation_failed', 'The span ends before it starts.');
  }

  private requireDraft(set: SetRow): void {
    if (set.status === 'withdrawn') throw withdrawn();
    if (set.status !== 'draft') throw new AppError(HttpStatus.CONFLICT, 'rule_set_in_force', 'A rule set in force is not edited; publish a new version.');
  }

  private async byId(id: string): Promise<SetRow> {
    const [row] = await this.db.select().from(ruleSets).where(eq(ruleSets.id, id));
    if (!row) throw notFound();
    return row;
  }

  private today(): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(this.clock.now());
  }

  private async views(rows: SetRow[]): Promise<RuleSetView[]> {
    if (rows.length === 0) return [];
    const sources = await this.db
      .select()
      .from(ruleSources)
      .where(inArray(ruleSources.ruleSetId, rows.map((r) => r.id)))
      .orderBy(asc(ruleSources.factKey), asc(ruleSources.createdAt), asc(ruleSources.id));
    const bySet = new Map<string, SourceRow[]>();
    for (const s of sources) bySet.set(s.ruleSetId, [...(bySet.get(s.ruleSetId) ?? []), s]);
    const today = this.today();
    return rows.map((r) => ({
      id: r.id,
      domain: r.domain,
      version: r.version,
      title: r.title,
      effectiveFrom: r.effectiveFrom,
      effectiveTo: r.effectiveTo,
      values: r.values,
      limitations: r.limitations,
      status: r.status,
      standing: ruleStanding(r, today),
      reviewer: r.reviewerName && r.reviewedOn ? { name: r.reviewerName, reviewedOn: r.reviewedOn } : null,
      reviewDueOn: r.reviewDueOn,
      activatedAt: r.activatedAt?.toISOString() ?? null,
      supersededBy: r.supersededBy,
      withdrawn: r.withdrawnAt && r.withdrawnReason ? { at: r.withdrawnAt.toISOString(), reason: r.withdrawnReason } : null,
      sources: (bySet.get(r.id) ?? []).map((s) => ({
        id: s.id,
        factKey: s.factKey,
        fact: s.fact,
        authority: s.authority,
        documentRef: s.documentRef,
        url: s.url,
        retrievedOn: s.retrievedOn,
        confidence: s.confidence,
        reviewerName: s.reviewerName,
      })),
    }));
  }
}

function overlaps(a: { effectiveFrom: string; effectiveTo: string | null }, b: { effectiveFrom: string; effectiveTo: string | null }): boolean {
  return (a.effectiveTo === null || b.effectiveFrom <= a.effectiveTo) && (b.effectiveTo === null || a.effectiveFrom <= b.effectiveTo);
}

function notFound(): AppError {
  return new AppError(HttpStatus.NOT_FOUND, 'rule_set_not_found', 'No such rule set.');
}

function withdrawn(): AppError {
  return new AppError(HttpStatus.CONFLICT, 'rule_set_withdrawn', 'A withdrawn rule set is final; publish a new version instead.');
}
