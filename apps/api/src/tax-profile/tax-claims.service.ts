import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { declarationDrafts, documents, taxClaimEvents, taxClaims, type TaxClaimState, type User } from '../db/schema';
import { checkUpload, storeDocument, type Upload } from '../documents/store';
import { isUniqueViolation } from '../ledger/ledger.service';
import { SpacesService } from '../spaces/spaces.service';

type ClaimRow = typeof taxClaims.$inferSelect;
type EventRow = typeof taxClaimEvents.$inferSelect;

/** FR-193: where a reported state may go next. Resolved and rejected end it. */
const NEXT: Record<TaxClaimState, TaxClaimState[]> = {
  preparing: ['submitted'],
  submitted: ['in_review', 'resolved', 'rejected'],
  in_review: ['resolved', 'rejected'],
  resolved: [],
  rejected: [],
};

/** States only move forward, so the furthest one reported is the current one. */
const RANK: Record<TaxClaimState, number> = { preparing: 0, submitted: 1, in_review: 2, resolved: 3, rejected: 3 };
const furthest = (rows: readonly EventRow[]): EventRow => rows.filter((e) => e.kind === 'state').reduce((a, b) => (RANK[b.state] > RANK[a.state] ? b : a));
const ordered = (rows: readonly EventRow[]): EventRow[] =>
  [...rows].sort((a, b) => a.reportedOn.localeCompare(b.reportedOn) || RANK[a.state] - RANK[b.state] || (a.kind === b.kind ? 0 : a.kind === 'state' ? -1 : 1) || a.createdAt.getTime() - b.createdAt.getTime());

export interface ClaimEventView {
  id: string;
  kind: 'state' | 'document';
  state: TaxClaimState;
  reportedOn: string;
  note: string | null;
  reason: string | null;
  disputeRoute: string | null;
  document: { filename: string; contentType: string; sizeBytes: number } | null;
  /** FR-194: every event is the taxpayer's own report. */
  reportedBy: 'user';
  createdAt: string;
}

/**
 * E18 / US-092: a balance-in-favour claim — what the taxpayer reported, in order. It never says the DGII
 * received or decided anything (FR-194); it has no ledger effect and is never an asset (FR-195).
 */
export interface TaxClaimView {
  id: string;
  obligation: 'it1';
  period: string;
  amountMinor: string;
  draftId: string | null;
  /** The latest state the taxpayer reported. */
  state: TaxClaimState;
  /** What may be reported next; empty once resolved or rejected. */
  next: TaxClaimState[];
  events: ClaimEventView[];
  createdAt: string;
}

export interface ClaimInput {
  obligation: 'it1';
  period: string;
  amountMinor: string;
  draftId?: string;
  note?: string;
  /** When the taxpayer began preparing it; today if not said. */
  startedOn?: string;
}

export interface ReportInput {
  state: TaxClaimState;
  reportedOn: string;
  note?: string;
  reason?: string;
  disputeRoute?: string;
}

@Injectable()
export class TaxClaimsService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
  ) {}

  async list(userId: string, spaceId: string): Promise<TaxClaimView[]> {
    await this.business(userId, spaceId, 'ledger.read');
    const rows = await this.db.select().from(taxClaims).where(eq(taxClaims.spaceId, spaceId)).orderBy(desc(taxClaims.createdAt));
    return this.views(rows);
  }

  /** A claim starts as `preparing`, in the taxpayer's words. */
  async open(actor: User, spaceId: string, idempotencyKey: string, input: ClaimInput): Promise<TaxClaimView> {
    const space = await this.business(actor.id, spaceId, 'ledger.post');
    const [replay] = await this.db.select().from(taxClaims).where(and(eq(taxClaims.spaceId, spaceId), eq(taxClaims.idempotencyKey, idempotencyKey)));
    if (replay) return (await this.views([replay]))[0]!;
    if (input.draftId) {
      const [draft] = await this.db.select({ id: declarationDrafts.id }).from(declarationDrafts).where(and(eq(declarationDrafts.spaceId, spaceId), eq(declarationDrafts.id, input.draftId)));
      if (!draft) throw new AppError(HttpStatus.NOT_FOUND, 'declaration_draft_not_found', 'No such draft.');
    }
    const today = this.today(space.timezone);
    const startedOn = input.startedOn ?? today;
    if (startedOn > today) throw new AppError(HttpStatus.BAD_REQUEST, 'date_in_future', 'A claim is recorded once it is being prepared.');
    const now = this.clock.now();
    try {
      const id = await this.db.transaction(async (tx) => {
        const [claim] = await tx
          .insert(taxClaims)
          .values({ spaceId, obligation: input.obligation, period: input.period, amountMinor: BigInt(input.amountMinor), draftId: input.draftId ?? null, idempotencyKey, actorUserId: actor.id, createdAt: now })
          .returning({ id: taxClaims.id });
        await tx.insert(taxClaimEvents).values({ spaceId, claimId: claim!.id, kind: 'state', state: 'preparing', reportedOn: startedOn, note: input.note?.trim() || null, actorUserId: actor.id, createdAt: now });
        return claim!.id;
      });
      return this.one(spaceId, id);
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      const [winner] = await this.db.select().from(taxClaims).where(and(eq(taxClaims.spaceId, spaceId), eq(taxClaims.idempotencyKey, idempotencyKey)));
      return (await this.views([winner!]))[0]!;
    }
  }

  /**
   * FR-193, FR-196: the taxpayer reports the next state. Forward only; a rejection needs the reason they
   * were given, and may name the route they will follow. Nothing here touches the ledger (FR-195).
   */
  async report(actor: User, spaceId: string, claimId: string, input: ReportInput): Promise<TaxClaimView> {
    const space = await this.business(actor.id, spaceId, 'ledger.post');
    const claim = await this.claim(spaceId, claimId);
    const current = await this.current(claim.id);
    if (!NEXT[current.state].includes(input.state)) {
      throw new AppError(HttpStatus.CONFLICT, 'claim_state_not_next', 'That state does not follow the one reported last.', { current: current.state, next: NEXT[current.state] });
    }
    if (input.reportedOn > this.today(space.timezone)) throw new AppError(HttpStatus.BAD_REQUEST, 'date_in_future', 'A state is reported once it happened.');
    if (input.reportedOn < current.reportedOn) throw new AppError(HttpStatus.BAD_REQUEST, 'date_before_last', 'A state is reported on or after the one before it.', { after: current.reportedOn });
    const reason = input.reason?.trim() || null;
    if (input.state === 'rejected' && !reason) throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'reason_required', 'Say the reason you were given for the rejection.');
    if (input.state !== 'rejected' && (reason || input.disputeRoute)) throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'reason_only_when_rejected', 'A reason and a route belong to a rejection.');
    await this.db.insert(taxClaimEvents).values({
      spaceId,
      claimId: claim.id,
      kind: 'state',
      state: input.state,
      reportedOn: input.reportedOn,
      note: input.note?.trim() || null,
      reason,
      disputeRoute: input.disputeRoute?.trim() || null,
      actorUserId: actor.id,
      createdAt: this.clock.now(),
    });
    return this.one(spaceId, claim.id);
  }

  /** FR-194: a document the taxpayer attaches — a receipt of submission, a letter — kept with the claim. */
  async attach(actor: User, spaceId: string, claimId: string, upload: Upload, input: { reportedOn: string; note: string | undefined }): Promise<TaxClaimView> {
    const space = await this.business(actor.id, spaceId, 'ledger.post');
    const claim = await this.claim(spaceId, claimId);
    const current = await this.current(claim.id);
    if (input.reportedOn > this.today(space.timezone)) throw new AppError(HttpStatus.BAD_REQUEST, 'date_in_future', 'A document is attached once it exists.');
    const file = checkUpload(upload, 'documento');
    const now = this.clock.now();
    await this.db.transaction(async (tx) => {
      const documentId = await storeDocument(tx, spaceId, actor.id, now, file);
      await tx.insert(taxClaimEvents).values({ spaceId, claimId: claim.id, kind: 'document', state: current.state, reportedOn: input.reportedOn, note: input.note?.trim() || null, documentId, actorUserId: actor.id, createdAt: now });
    });
    return this.one(spaceId, claim.id);
  }

  async file(userId: string, spaceId: string, claimId: string, eventId: string) {
    await this.business(userId, spaceId, 'ledger.read');
    const [row] = await this.db
      .select({ doc: documents })
      .from(taxClaimEvents)
      .innerJoin(documents, eq(documents.id, taxClaimEvents.documentId))
      .where(and(eq(taxClaimEvents.id, eventId), eq(taxClaimEvents.claimId, claimId), eq(taxClaimEvents.spaceId, spaceId)));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'claim_document_not_found', 'No such document.');
    return row.doc;
  }

  private async one(spaceId: string, id: string): Promise<TaxClaimView> {
    return (await this.views([await this.claim(spaceId, id)]))[0]!;
  }

  private async views(rows: ClaimRow[]): Promise<TaxClaimView[]> {
    if (rows.length === 0) return [];
    const events = await this.db.select().from(taxClaimEvents).where(inArray(taxClaimEvents.claimId, rows.map((r) => r.id)));
    const docIds = events.map((e) => e.documentId).filter((x): x is string => x !== null);
    const docs = docIds.length
      ? await this.db.select({ id: documents.id, filename: documents.filename, contentType: documents.contentType, sizeBytes: documents.sizeBytes }).from(documents).where(inArray(documents.id, docIds))
      : [];
    return rows.map((r) => {
      const mine = ordered(events.filter((e) => e.claimId === r.id));
      const state = furthest(mine).state;
      return {
        id: r.id,
        obligation: 'it1' as const,
        period: r.period,
        amountMinor: r.amountMinor.toString(),
        draftId: r.draftId,
        state,
        next: NEXT[state],
        events: mine.map((e) => eventView(e, docs.find((d) => d.id === e.documentId) ?? null)),
        createdAt: r.createdAt.toISOString(),
      };
    });
  }

  private async current(claimId: string): Promise<EventRow> {
    return furthest(await this.db.select().from(taxClaimEvents).where(eq(taxClaimEvents.claimId, claimId)));
  }

  private async claim(spaceId: string, id: string): Promise<ClaimRow> {
    const [row] = await this.db.select().from(taxClaims).where(and(eq(taxClaims.spaceId, spaceId), eq(taxClaims.id, id)));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'tax_claim_not_found', 'No such claim.');
    return row;
  }

  private today(timezone: string): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(this.clock.now());
  }

  private async business(userId: string, spaceId: string, action: 'ledger.post' | 'ledger.read') {
    const space = await this.spaces.requirePermission(userId, spaceId, action);
    if (space.kind !== 'business') throw new AppError(HttpStatus.BAD_REQUEST, 'business_only', 'A tax claim is for a business.');
    return space;
  }
}

function eventView(e: EventRow, doc: { filename: string; contentType: string; sizeBytes: number } | null): ClaimEventView {
  return {
    id: e.id,
    kind: e.kind,
    state: e.state,
    reportedOn: e.reportedOn,
    note: e.note,
    reason: e.reason,
    disputeRoute: e.disputeRoute,
    document: doc ? { filename: doc.filename, contentType: doc.contentType, sizeBytes: doc.sizeBytes } : null,
    reportedBy: 'user',
    createdAt: e.createdAt.toISOString(),
  };
}
