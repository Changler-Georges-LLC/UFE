import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { type Control, controlIncidents, type ControlIncident } from '../db/schema';
import { SpacesService } from '../spaces/spaces.service';

export interface ControlFigure {
  control: Control;
  ledgerMinor: string;
  openItemsMinor: string;
  matches: boolean;
}

export interface IncidentView {
  id: string;
  control: Control;
  ledgerMinor: string;
  openItemsMinor: string;
  detectedAt: string;
  resolvedAt: string | null;
}

export interface ControlsView {
  controls: ControlFigure[];
  /** True while an incident is open: the business posts nothing until it is resolved. */
  blocked: boolean;
  incidents: IncidentView[];
}

const incidentView = (i: ControlIncident): IncidentView => ({
  id: i.id,
  control: i.control,
  ledgerMinor: i.ledgerMinor.toString(),
  openItemsMinor: i.openItemsMinor.toString(),
  detectedAt: i.detectedAt.toISOString(),
  resolvedAt: i.resolvedAt?.toISOString() ?? null,
});

/**
 * US-046 / FR-091, FR-092. The database checks both control accounts at the commit of every business
 * posting (migration 0039); this shows where they stand, and lets an owner re-check once a drift is
 * repaired — the only way an incident closes.
 */
@Injectable()
export class ControlsService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
  ) {}

  async status(userId: string, spaceId: string): Promise<ControlsView> {
    await this.business(userId, spaceId, 'ledger.read');
    return this.view(spaceId);
  }

  /** Resolves every open incident if both controls match now; otherwise records what is still wrong. */
  async recheck(userId: string, spaceId: string): Promise<ControlsView> {
    await this.business(userId, spaceId, 'ledger.post');
    const figures = await this.figures(spaceId);
    if (figures.every((f) => f.matches)) {
      await this.db
        .update(controlIncidents)
        .set({ resolvedAt: this.clock.now(), resolvedByUserId: userId })
        .where(and(eq(controlIncidents.spaceId, spaceId), isNull(controlIncidents.resolvedAt)));
    } else {
      await this.db.execute(sql`select ufe_record_control_incidents(${spaceId}::uuid)`);
    }
    return this.view(spaceId);
  }

  private async view(spaceId: string): Promise<ControlsView> {
    const controls = await this.figures(spaceId);
    const incidents = await this.db
      .select()
      .from(controlIncidents)
      .where(eq(controlIncidents.spaceId, spaceId))
      .orderBy(desc(controlIncidents.detectedAt))
      .limit(20);
    return { controls, blocked: incidents.some((i) => i.resolvedAt === null), incidents: incidents.map(incidentView) };
  }

  private async figures(spaceId: string): Promise<ControlFigure[]> {
    const rows = await this.db
      .execute(sql`select control, ledger_minor::text, open_items_minor::text from ufe_control_figures(${spaceId}::uuid)`)
      .then((r) => r.rows as { control: Control; ledger_minor: string; open_items_minor: string }[]);
    return rows.map((r) => ({ control: r.control, ledgerMinor: r.ledger_minor, openItemsMinor: r.open_items_minor, matches: r.ledger_minor === r.open_items_minor }));
  }

  private async business(userId: string, spaceId: string, action: 'ledger.post' | 'ledger.read') {
    const space = await this.spaces.requirePermission(userId, spaceId, action);
    if (space.kind !== 'business') throw new AppError(HttpStatus.CONFLICT, 'business_only', 'Control accounts belong to a business.');
    return space;
  }
}
