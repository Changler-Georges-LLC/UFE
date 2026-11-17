import { Inject, Injectable } from '@nestjs/common';
import { type Holiday, type HolidayKey, nonWorkingDay, type NonWorkingDay, type SourceConfidence } from '@ufe/shared';
import { and, asc, gte, lte } from 'drizzle-orm';
import { Database, DB } from '../db/database';
import { holidays } from '../db/schema';

export interface HolidayView extends Holiday {
  key: HolidayKey;
  moved: boolean;
  source: { url: string; title: string; retrievedOn: string; confidence: SourceConfidence };
}

/** Ley 139-97: the Dominican holidays as published, and what they mean for a date. */
@Injectable()
export class HolidaysService {
  constructor(@Inject(DB) private readonly db: Database) {}

  async between(from: string, to: string): Promise<HolidayView[]> {
    const rows = await this.db.select().from(holidays).where(and(gte(holidays.observedOn, from), lte(holidays.observedOn, to))).orderBy(asc(holidays.observedOn));
    return rows.map((h) => ({
      observedOn: h.observedOn,
      key: h.key,
      originalOn: h.originalOn,
      moved: h.observedOn !== h.originalOn,
      source: { url: h.sourceUrl, title: h.sourceTitle, retrievedOn: h.retrievedOn, confidence: h.confidence },
    }));
  }

  /** The years whose calendar is in the table: outside them, only weekends are known. */
  async years(): Promise<number[]> {
    const rows = await this.db.selectDistinct({ day: holidays.observedOn }).from(holidays);
    return [...new Set(rows.map((r) => Number(r.day.slice(0, 4))))].sort();
  }

  /**
   * For each of the dates that falls on a weekend or a holiday: why, and the next working day. Dates
   * that are worked are left out. A week of slack lets the next working day be found past `to`.
   */
  async nonWorking(dates: readonly string[]): Promise<Record<string, NonWorkingDay>> {
    if (dates.length === 0) return {};
    const sorted = [...dates].sort();
    const list = await this.between(sorted[0]!, plus(sorted.at(-1)!, 10));
    const out: Record<string, NonWorkingDay> = {};
    for (const d of new Set(dates)) {
      const n = nonWorkingDay(d, list);
      if (n) out[d] = n;
    }
    return out;
  }
}

function plus(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
