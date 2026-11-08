import { Inject, Injectable, Logger } from '@nestjs/common';
import { Clock } from '../common/clock';
import { Database, DB } from '../db/database';
import { commercialEvents, type CommercialEventKind } from '../db/schema';

export interface EventDetail {
  spaceKind?: string | null;
  capability?: string | null;
  cadence?: string | null;
  method?: string | null;
  catalogueVersion?: number | null;
}

/**
 * US-080 / FR-159: writes one commercial moment. Measuring must never break what it measures: a failure
 * to record is logged and swallowed, and the person's request goes on.
 */
@Injectable()
export class CommercialEventsService {
  private readonly logger = new Logger('CommercialEvents');

  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
  ) {}

  async record(userId: string | null | undefined, kind: CommercialEventKind, detail: EventDetail = {}): Promise<void> {
    if (!userId) return;
    try {
      await this.db.insert(commercialEvents).values({
        userId,
        kind,
        spaceKind: detail.spaceKind ?? null,
        capability: detail.capability ?? null,
        cadence: detail.cadence ?? null,
        method: detail.method ?? null,
        catalogueVersion: detail.catalogueVersion ?? null,
        at: this.clock.now(),
      });
    } catch (err) {
      this.logger.warn(`could not record ${kind}: ${(err as Error).message}`);
    }
  }
}
