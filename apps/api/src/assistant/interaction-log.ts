import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { Clock } from '../common/clock';
import { Database, DB } from '../db/database';
import { assistantInteractions } from '../db/schema';

export type InteractionRecord = Omit<typeof assistantInteractions.$inferInsert, 'id' | 'createdAt' | 'requestHash'> & { request: string };

/**
 * E32 / FR-317: the one place the assistant writes — its own record of each interaction. Nothing else
 * under src/assistant inserts, updates or deletes (a test reads the source to keep it that way).
 */
@Injectable()
export class InteractionLog {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
  ) {}

  async record(entry: InteractionRecord): Promise<string> {
    const { request, ...rest } = entry;
    const [row] = await this.db
      .insert(assistantInteractions)
      .values({ ...rest, requestHash: createHash('sha256').update(request).digest('hex'), createdAt: this.clock.now() })
      .returning({ id: assistantInteractions.id });
    return row!.id;
  }
}
