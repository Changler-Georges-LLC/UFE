import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { CreditBureau, DisputeAddableKind, DisputeClaim, DisputeEventKind, DisputeOutcome, DisputeParty } from '@ufe/shared';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { creditDisputeEvents, creditDisputes, creditRecords, documents } from '../db/schema';
import { checkUpload, storeDocument, type Upload } from '../documents/store';
import { SpacesService } from '../spaces/spaces.service';

const TZ = 'America/Santo_Domingo';

export interface DisputeEventView {
  id: string;
  kind: DisputeEventKind;
  occurredOn: string;
  party: DisputeParty | null;
  summary: string;
  expectedBy: string | null;
  document: { filename: string; contentType: string; sizeBytes: number } | null;
  recordedAt: string;
}

export interface DisputeView {
  id: string;
  recordId: string | null;
  lender: string;
  bureau: CreditBureau | null;
  bureauName: string | null;
  claimKind: DisputeClaim;
  claim: string;
  openedOn: string;
  status: 'open' | 'closed';
  outcome: { outcome: DisputeOutcome; on: string } | null;
  /** Something was sent and nothing has come back since — and whether the reply is late. */
  waiting: { since: string; party: DisputeParty | null; expectedBy: string | null; overdue: boolean } | null;
  events: DisputeEventView[];
}

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

/**
 * E25 / US-113 / FR-256: a dispute is a timeline — opened, sent, received, evidence, notes, and how it
 * ended — each step dated and never rewritten. Silence after a letter shows, so a correction is tracked
 * rather than hoped for. It records what happened; it never predicts how a dispute will go.
 */
@Injectable()
export class DisputesService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
  ) {}

  async list(userId: string, spaceId: string): Promise<DisputeView[]> {
    await this.personal(userId, spaceId, 'ledger.read');
    const rows = await this.db.select().from(creditDisputes).where(eq(creditDisputes.spaceId, spaceId)).orderBy(desc(creditDisputes.openedOn), desc(creditDisputes.createdAt));
    return this.views(rows);
  }

  async open(
    userId: string,
    spaceId: string,
    input: { recordId: string | null; lender: string; bureau: CreditBureau | null; bureauName: string | null; claimKind: DisputeClaim; claim: string; openedOn: string },
  ): Promise<DisputeView> {
    await this.personal(userId, spaceId, 'ledger.post');
    this.notAfterToday(input.openedOn);
    if (input.recordId) {
      const [record] = await this.db.select({ id: creditRecords.id }).from(creditRecords).where(and(eq(creditRecords.id, input.recordId), eq(creditRecords.spaceId, spaceId)));
      if (!record) throw new AppError(HttpStatus.NOT_FOUND, 'credit_record_not_found', 'No such recorded report.');
    }
    if (input.bureau === 'other' && !input.bureauName?.trim()) throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'bureau_name_required', 'Name the bureau.');
    const now = this.clock.now();
    const id = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(creditDisputes)
        .values({
          spaceId,
          recordId: input.recordId,
          lender: input.lender.trim(),
          bureau: input.bureau,
          bureauName: input.bureau === 'other' ? input.bureauName!.trim() : null,
          claimKind: input.claimKind,
          claim: input.claim.trim(),
          openedOn: input.openedOn,
          createdBy: userId,
          createdAt: now,
        })
        .returning({ id: creditDisputes.id });
      await this.append(tx, spaceId, row!.id, userId, { kind: 'opened', occurredOn: input.openedOn, party: 'me', summary: input.claim.trim(), expectedBy: null, documentId: null });
      return row!.id;
    });
    return this.one(spaceId, id);
  }

  /** A letter sent, a reply received, or a note — dated, with who it was with. */
  async add(
    userId: string,
    spaceId: string,
    disputeId: string,
    input: { kind: DisputeAddableKind; occurredOn: string; party: DisputeParty | null; summary: string; expectedBy: string | null },
  ): Promise<DisputeView> {
    await this.personal(userId, spaceId, 'ledger.post');
    const d = await this.find(spaceId, disputeId);
    this.dated(d, input.occurredOn);
    // After its outcome, a dispute only takes notes: what happened is settled.
    if (d.outcome && input.kind !== 'note') throw new AppError(HttpStatus.CONFLICT, 'dispute_closed', 'This dispute has its outcome; only notes can be added.');
    if (input.expectedBy && input.kind !== 'sent') throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'expected_only_when_sent', 'A reply date belongs to something sent.');
    if (input.expectedBy && input.expectedBy < input.occurredOn) throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'expected_before_sent', 'A reply cannot be expected before it was sent.');
    await this.db.transaction((tx) => this.append(tx, spaceId, d.id, userId, { ...input, summary: input.summary.trim(), documentId: null }));
    return this.one(spaceId, d.id);
  }

  /** Evidence: a file (a letter, the report, a receipt), kept with the dispute. */
  async evidence(userId: string, spaceId: string, disputeId: string, upload: Upload, input: { occurredOn: string; summary: string }): Promise<DisputeView> {
    await this.personal(userId, spaceId, 'ledger.post');
    const d = await this.find(spaceId, disputeId);
    this.dated(d, input.occurredOn);
    if (d.outcome) throw new AppError(HttpStatus.CONFLICT, 'dispute_closed', 'This dispute has its outcome; only notes can be added.');
    const file = checkUpload(upload, 'evidencia');
    const now = this.clock.now();
    await this.db.transaction(async (tx) => {
      const documentId = await storeDocument(tx, spaceId, userId, now, file);
      await this.append(tx, spaceId, d.id, userId, { kind: 'evidence', occurredOn: input.occurredOn, party: 'me', summary: input.summary.trim() || file.filename, expectedBy: null, documentId });
    });
    return this.one(spaceId, d.id);
  }

  async file(userId: string, spaceId: string, disputeId: string, eventId: string) {
    await this.personal(userId, spaceId, 'ledger.read');
    const [row] = await this.db
      .select({ doc: documents })
      .from(creditDisputeEvents)
      .innerJoin(documents, eq(documents.id, creditDisputeEvents.documentId))
      .where(and(eq(creditDisputeEvents.id, eventId), eq(creditDisputeEvents.disputeId, disputeId), eq(creditDisputeEvents.spaceId, spaceId)));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'evidence_not_found', 'No such evidence.');
    return row.doc;
  }

  /** How it ended — once. The dispute closes; its timeline stays. */
  async close(userId: string, spaceId: string, disputeId: string, input: { outcome: DisputeOutcome; occurredOn: string; summary: string }): Promise<DisputeView> {
    await this.personal(userId, spaceId, 'ledger.post');
    const d = await this.find(spaceId, disputeId);
    this.dated(d, input.occurredOn);
    if (d.outcome) throw new AppError(HttpStatus.CONFLICT, 'dispute_closed', 'This dispute already has its outcome.');
    await this.db.transaction(async (tx) => {
      await tx.update(creditDisputes).set({ outcome: input.outcome, outcomeOn: input.occurredOn }).where(eq(creditDisputes.id, d.id));
      await this.append(tx, spaceId, d.id, userId, { kind: 'outcome', occurredOn: input.occurredOn, party: null, summary: input.summary.trim(), expectedBy: null, documentId: null });
    });
    return this.one(spaceId, d.id);
  }

  // ---------------------------------------------------------------------------------------------

  private async append(
    tx: Tx,
    spaceId: string,
    disputeId: string,
    userId: string,
    e: { kind: DisputeEventKind; occurredOn: string; party: DisputeParty | null; summary: string; expectedBy: string | null; documentId: string | null },
  ): Promise<void> {
    const [{ next }] = (await tx
      .select({ next: sql<number>`coalesce(max(${creditDisputeEvents.position}), 0)::int + 1` })
      .from(creditDisputeEvents)
      .where(eq(creditDisputeEvents.disputeId, disputeId))) as [{ next: number }];
    await tx.insert(creditDisputeEvents).values({ spaceId, disputeId, position: next, ...e, recordedBy: userId, recordedAt: this.clock.now() });
  }

  private async one(spaceId: string, id: string): Promise<DisputeView> {
    return (await this.views(await this.db.select().from(creditDisputes).where(and(eq(creditDisputes.id, id), eq(creditDisputes.spaceId, spaceId)))))[0]!;
  }

  private async views(rows: (typeof creditDisputes.$inferSelect)[]): Promise<DisputeView[]> {
    if (rows.length === 0) return [];
    const events = await this.db
      .select({ e: creditDisputeEvents, filename: documents.filename, contentType: documents.contentType, sizeBytes: documents.sizeBytes })
      .from(creditDisputeEvents)
      .leftJoin(documents, eq(documents.id, creditDisputeEvents.documentId))
      .where(inArray(creditDisputeEvents.disputeId, rows.map((r) => r.id)))
      .orderBy(asc(creditDisputeEvents.occurredOn), asc(creditDisputeEvents.position));
    const today = this.today();
    return rows.map((d) => {
      const mine = events.filter(({ e }) => e.disputeId === d.id);
      // Waiting: the last thing sent, with nothing received and no outcome on or after it.
      const lastSent = [...mine].reverse().find(({ e }) => e.kind === 'sent');
      const answered = lastSent && mine.some(({ e }) => (e.kind === 'received' || e.kind === 'outcome') && (e.occurredOn > lastSent.e.occurredOn || (e.occurredOn === lastSent.e.occurredOn && e.position > lastSent.e.position)));
      const waiting =
        lastSent && !answered && !d.outcome
          ? { since: lastSent.e.occurredOn, party: lastSent.e.party, expectedBy: lastSent.e.expectedBy, overdue: lastSent.e.expectedBy !== null && today > lastSent.e.expectedBy }
          : null;
      return {
        id: d.id,
        recordId: d.recordId,
        lender: d.lender,
        bureau: d.bureau,
        bureauName: d.bureauName,
        claimKind: d.claimKind,
        claim: d.claim,
        openedOn: d.openedOn,
        status: d.outcome ? 'closed' : 'open',
        outcome: d.outcome ? { outcome: d.outcome, on: d.outcomeOn! } : null,
        waiting,
        events: mine.map(({ e, filename, contentType, sizeBytes }) => ({
          id: e.id,
          kind: e.kind,
          occurredOn: e.occurredOn,
          party: e.party,
          summary: e.summary,
          expectedBy: e.expectedBy,
          document: e.documentId && filename ? { filename, contentType: contentType!, sizeBytes: sizeBytes! } : null,
          recordedAt: e.recordedAt.toISOString(),
        })),
      };
    });
  }

  private async find(spaceId: string, id: string) {
    const [d] = await this.db.select().from(creditDisputes).where(and(eq(creditDisputes.id, id), eq(creditDisputes.spaceId, spaceId)));
    if (!d) throw new AppError(HttpStatus.NOT_FOUND, 'dispute_not_found', 'No such dispute.');
    return d;
  }

  /** A step happens on or after the dispute was opened, and not after today. */
  private dated(d: { openedOn: string }, on: string): void {
    this.notAfterToday(on);
    if (on < d.openedOn) throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'before_opening', 'This happened before the dispute was opened.');
  }

  private notAfterToday(on: string): void {
    if (on > this.today()) throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'date_future', 'That date is after today.');
  }

  private async personal(userId: string, spaceId: string, action: 'ledger.read' | 'ledger.post'): Promise<void> {
    const space = await this.spaces.requirePermission(userId, spaceId, action);
    if (space.kind !== 'personal') throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'personal_space_only', 'A credit dispute is kept in your personal space.');
  }

  private today(): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(this.clock.now());
  }
}
