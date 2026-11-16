import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { scenarios, scenarioVersions, User } from '../db/schema';
import { lastDayOf } from '../fixed-assets/schedule';
import { SpacesService } from '../spaces/spaces.service';
import { ForecastService } from './forecast.service';

export interface ScenarioInput {
  name?: string;
  months?: number;
  exclude?: string[];
  scale?: Record<string, number>;
  note?: string;
}

export interface VersionView {
  version: number;
  asOf: string;
  note: string | null;
  startCashMinor: string;
  overrides: { exclude: string[]; scale: Record<string, number> };
  assumptions: { id: string; kind: string; label: string | null; totalMinor: string; flags: string[]; excluded: boolean; percent: number }[];
  /** FR-296: each month as believed, beside the baseline, held to what happened — once it has. */
  comparison: { month: string; scenarioMinor: string; baselineMinor: string; actualMinor: string | null; complete: boolean }[];
  createdAt: string;
}

export interface ScenarioView {
  id: string;
  name: string;
  versions: VersionView[];
  createdAt: string;
}

/**
 * E29 / US-127 / FR-295, FR-296, AC-29.3: a scenario saved as a record of belief — the inputs as the person
 * set them, frozen with the baseline beside them — versioned, and later held against what happened.
 * Saving one touches nothing in the books; nothing here ever says which scenario to choose (FR-297).
 */
@Injectable()
export class ScenariosService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly forecasts: ForecastService,
  ) {}

  async list(userId: string, spaceId: string): Promise<ScenarioView[]> {
    const space = await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const today = this.today(space.timezone);
    const rows = await this.db.select().from(scenarios).where(eq(scenarios.spaceId, spaceId)).orderBy(desc(scenarios.createdAt));
    if (rows.length === 0) return [];
    const versions = await this.db
      .select()
      .from(scenarioVersions)
      .where(
        inArray(
          scenarioVersions.scenarioId,
          rows.map((r) => r.id),
        ),
      )
      .orderBy(asc(scenarioVersions.version));
    // What the money actually stood at each month's end — or today, for the month under way.
    const months = [...new Set(versions.flatMap((v) => v.months))].filter((m) => `${m}-01` <= today);
    const actual = new Map<string, string>();
    for (const m of months) {
      const until = lastDayOf(m) < today ? lastDayOf(m) : today;
      const r = (
        await this.db.execute(sql`
          select coalesce(sum(case when l.direction = 'debit' then l.amount_minor else -l.amount_minor end), 0)::text as v
            from journal_lines l join accounts a on a.id = l.account_id join journal_entries e on e.id = l.entry_id
           where a.space_id = ${spaceId} and a.money_kind is not null and a.money_kind <> 'credit_card' and e.entry_date <= ${until}::date
        `)
      ).rows[0] as { v: string };
      actual.set(m, r.v);
    }
    return rows.map((s) => ({
      id: s.id,
      name: s.name,
      createdAt: s.createdAt.toISOString(),
      versions: versions
        .filter((v) => v.scenarioId === s.id)
        .map((v) => ({
          version: v.version,
          asOf: v.asOf,
          note: v.note,
          startCashMinor: v.startCashMinor.toString(),
          overrides: v.overrides,
          assumptions: v.assumptions,
          comparison: v.months.map((m, i) => ({
            month: m,
            scenarioMinor: v.series[i]!,
            baselineMinor: v.baselineSeries[i]!,
            actualMinor: actual.get(m) ?? null,
            complete: lastDayOf(m) < today,
          })),
          createdAt: v.createdAt.toISOString(),
        })),
    }));
  }

  /** FR-296: a scenario saved — version 1 — from the inputs as the person set them. */
  async create(actor: User, spaceId: string, input: ScenarioInput & { name: string }): Promise<ScenarioView[]> {
    await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    const snapshot = await this.snapshot(actor.id, spaceId, input);
    await this.db.transaction(async (tx) => {
      const [s] = await tx.insert(scenarios).values({ spaceId, name: input.name.trim(), actorUserId: actor.id, createdAt: this.clock.now() }).returning({ id: scenarios.id });
      await tx.insert(scenarioVersions).values({ ...snapshot, spaceId, scenarioId: s!.id, version: 1, note: input.note?.trim() || null, actorUserId: actor.id, createdAt: this.clock.now() });
    });
    return this.list(actor.id, spaceId);
  }

  /** FR-296: a new version — the same scenario restated today, with the same inputs unless changed. Earlier versions stay. */
  async addVersion(actor: User, spaceId: string, scenarioId: string, input: ScenarioInput): Promise<ScenarioView[]> {
    await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    const [s] = await this.db
      .select()
      .from(scenarios)
      .where(and(eq(scenarios.id, scenarioId), eq(scenarios.spaceId, spaceId)));
    if (!s) throw new AppError(HttpStatus.NOT_FOUND, 'scenario_not_found', 'No such scenario in this space.');
    const [last] = await this.db.select().from(scenarioVersions).where(eq(scenarioVersions.scenarioId, s.id)).orderBy(desc(scenarioVersions.version)).limit(1);
    const snapshot = await this.snapshot(actor.id, spaceId, {
      months: input.months ?? last!.months.length,
      exclude: input.exclude ?? last!.overrides.exclude,
      scale: input.scale ?? last!.overrides.scale,
    });
    try {
      await this.db.insert(scenarioVersions).values({ ...snapshot, spaceId, scenarioId: s.id, version: last!.version + 1, note: input.note?.trim() || null, actorUserId: actor.id, createdAt: this.clock.now() });
    } catch (err) {
      const code = (err as { code?: string }).code ?? (err as { cause?: { code?: string } }).cause?.code;
      if (code === '23505') throw new AppError(HttpStatus.CONFLICT, 'version_conflict', 'Another version was saved at the same moment; look again.');
      throw err;
    }
    return this.list(actor.id, spaceId);
  }

  /** What the person believes now: the inputs as they set them, carried to month ends, beside the baseline. */
  private async snapshot(userId: string, spaceId: string, input: ScenarioInput) {
    const months = input.months ?? 3;
    const f = await this.forecasts.scenario(userId, spaceId, { months, exclude: input.exclude ?? [], scale: input.scale ?? {} });
    // INV-38: no baseline, nothing to save — a path without its straight line beside it is not kept.
    if (!f.baseline || !f.scenarioSeries) throw new AppError(HttpStatus.CONFLICT, 'baseline_required', 'There is not enough history yet for a baseline, so there is nothing to save.');
    return {
      asOf: f.asOf,
      months: f.months,
      startCashMinor: BigInt(f.currentCashMinor),
      overrides: { exclude: input.exclude ?? [], scale: input.scale ?? {} },
      assumptions: f.assumptions.map((a) => ({ id: a.id, kind: a.kind, label: a.label, totalMinor: a.totalMinor, flags: a.flags, excluded: a.override.excluded, percent: a.override.percent })),
      series: f.scenarioSeries,
      baselineSeries: f.baseline.series,
    };
  }

  private today(timezone: string): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(this.clock.now());
  }
}
