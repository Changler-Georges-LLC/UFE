import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { type CreditBureau, type CreditItemKind, type CreditItemStatus } from '@ufe/shared';
import { and, asc, desc, eq, gt, inArray, lte } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { creditRecordItems, creditRecords } from '../db/schema';
import { SpacesService } from '../spaces/spaces.service';

const TZ = 'America/Santo_Domingo';

export interface CreditItemInput {
  lender: string;
  kind: CreditItemKind;
  status: CreditItemStatus;
  currency: string;
  balanceMinor: string | null;
  limitMinor: string | null;
  daysLate: number | null;
}

export interface CreditRecordView {
  id: string;
  /** FR-254: the person's own record of what a report said — never verified. */
  label: 'user_recorded';
  source: 'user_recorded';
  bureau: CreditBureau;
  bureauName: string | null;
  reportDate: string;
  note: string | null;
  retainUntil: string;
  createdAt: string;
  items: (Omit<CreditItemInput, 'balanceMinor' | 'limitMinor'> & { balanceMinor: string | null; limitMinor: string | null })[];
}

/**
 * E25 / US-112: what a credit report says, as the person recorded it (FR-253, FR-254) — available with
 * no agreement with any bureau, labelled as theirs, kept only as long as they chose (AC-25.2). It is a
 * record, never an assessment: no score, no verdict, no lender suggested (FR-257).
 */
@Injectable()
export class CreditService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
  ) {}

  /** What is still within its retention; how many were removed is said, not shown. */
  async list(userId: string, spaceId: string): Promise<CreditRecordView[]> {
    await this.personal(userId, spaceId, 'ledger.read');
    const rows = await this.db
      .select()
      .from(creditRecords)
      .where(and(eq(creditRecords.spaceId, spaceId), gt(creditRecords.retainUntil, this.today())))
      .orderBy(desc(creditRecords.reportDate), desc(creditRecords.createdAt));
    return this.withItems(rows);
  }

  /** AC-25.2: past its retention, a record is not displayable — even if the daily removal has not run yet. */
  async get(userId: string, spaceId: string, id: string): Promise<CreditRecordView> {
    await this.personal(userId, spaceId, 'ledger.read');
    const [row] = await this.db.select().from(creditRecords).where(and(eq(creditRecords.id, id), eq(creditRecords.spaceId, spaceId)));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'credit_record_not_found', 'No such record.');
    if (row.retainUntil <= this.today()) throw new AppError(HttpStatus.GONE, 'credit_record_expired', 'This record passed the date it was kept until; it is no longer shown.');
    return (await this.withItems([row]))[0]!;
  }

  async record(
    userId: string,
    spaceId: string,
    input: { bureau: CreditBureau; bureauName: string | null; reportDate: string; retainMonths: number; note: string | null; items: CreditItemInput[] },
  ): Promise<CreditRecordView> {
    await this.personal(userId, spaceId, 'ledger.post');
    const today = this.today();
    if (input.reportDate > today) throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'report_date_future', 'A report cannot be dated after today.');
    if (input.bureau === 'other' && !input.bureauName?.trim()) throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'bureau_name_required', 'Name the bureau.');
    // Kept for the chosen months from the day it is recorded.
    const until = new Date(`${today}T12:00:00Z`);
    until.setUTCMonth(until.getUTCMonth() + input.retainMonths);
    const now = this.clock.now();
    const id = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(creditRecords)
        .values({ spaceId, bureau: input.bureau, bureauName: input.bureau === 'other' ? input.bureauName!.trim() : null, reportDate: input.reportDate, note: input.note, retainUntil: until.toISOString().slice(0, 10), recordedBy: userId, createdAt: now })
        .returning({ id: creditRecords.id });
      if (input.items.length) {
        await tx.insert(creditRecordItems).values(
          input.items.map((it, i) => ({
            spaceId,
            recordId: row!.id,
            position: i + 1,
            lender: it.lender.trim(),
            kind: it.kind,
            status: it.status,
            currency: it.currency,
            balanceMinor: it.balanceMinor === null ? null : BigInt(it.balanceMinor),
            limitMinor: it.limitMinor === null ? null : BigInt(it.limitMinor),
            daysLate: it.daysLate,
          })),
        );
      }
      return row!.id;
    });
    return this.get(userId, spaceId, id);
  }

  async remove(userId: string, spaceId: string, id: string): Promise<void> {
    await this.personal(userId, spaceId, 'ledger.post');
    await this.db.transaction(async (tx) => {
      const [row] = await tx.select({ id: creditRecords.id }).from(creditRecords).where(and(eq(creditRecords.id, id), eq(creditRecords.spaceId, spaceId)));
      if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'credit_record_not_found', 'No such record.');
      await tx.delete(creditRecordItems).where(eq(creditRecordItems.recordId, id));
      await tx.delete(creditRecords).where(eq(creditRecords.id, id));
    });
  }

  /** The daily run: records past their retention are deleted, items first. Returns how many. */
  async expire(): Promise<number> {
    const due = await this.db.select({ id: creditRecords.id }).from(creditRecords).where(lte(creditRecords.retainUntil, this.today()));
    if (due.length === 0) return 0;
    const ids = due.map((d) => d.id);
    await this.db.transaction(async (tx) => {
      await tx.delete(creditRecordItems).where(inArray(creditRecordItems.recordId, ids));
      await tx.delete(creditRecords).where(inArray(creditRecords.id, ids));
    });
    return ids.length;
  }

  // ---------------------------------------------------------------------------------------------

  /** A credit report is one person's: it is recorded in their personal space only. */
  private async personal(userId: string, spaceId: string, action: 'ledger.read' | 'ledger.post'): Promise<void> {
    const space = await this.spaces.requirePermission(userId, spaceId, action);
    if (space.kind !== 'personal') throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'personal_space_only', 'A credit report is recorded in your personal space.');
  }

  private async withItems(rows: (typeof creditRecords.$inferSelect)[]): Promise<CreditRecordView[]> {
    if (rows.length === 0) return [];
    const items = await this.db
      .select()
      .from(creditRecordItems)
      .where(inArray(creditRecordItems.recordId, rows.map((r) => r.id)))
      .orderBy(asc(creditRecordItems.position));
    return rows.map((r) => ({
      id: r.id,
      label: 'user_recorded',
      source: r.source,
      bureau: r.bureau,
      bureauName: r.bureauName,
      reportDate: r.reportDate,
      note: r.note,
      retainUntil: r.retainUntil,
      createdAt: r.createdAt.toISOString(),
      items: items
        .filter((i) => i.recordId === r.id)
        .map((i) => ({ lender: i.lender, kind: i.kind, status: i.status, currency: i.currency, balanceMinor: i.balanceMinor?.toString() ?? null, limitMinor: i.limitMinor?.toString() ?? null, daysLate: i.daysLate })),
    }));
  }

  private today(): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(this.clock.now());
  }
}
