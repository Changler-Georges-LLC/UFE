import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { canTransition, ECF_NEXT, ECF_SALE_TYPES, ECF_TYPES_NEEDING_BUYER, type EcfSaleType, type EcfState, isKnownRejection, parseNcf, submissionKey } from '@ufe/shared';
import { and, asc, desc, eq, inArray, like, ne } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { customers, ecfDocuments, ecfTransitions, saleLines, sales, type User } from '../db/schema';
import { isUniqueViolation } from '../ledger/ledger.service';
import { SpacesService } from '../spaces/spaces.service';
import { TaxProfileService } from '../tax-profile/tax-profile.service';
import { EcfPartner, type EcfForPartner, type PartnerAnswer } from './partner';

type DocumentRow = typeof ecfDocuments.$inferSelect;
type TransitionRow = typeof ecfTransitions.$inferSelect;
type Db = Pick<Database, 'select' | 'insert'>;

export interface EcfTransitionView {
  seq: number;
  from: EcfState | null;
  to: EcfState;
  /** FR-198: who moved it — the user, or the partner's answer. */
  actor: 'user' | 'partner';
  attempt: number | null;
  partnerReference: string | null;
  code: string | null;
  message: string | null;
  at: string;
}

/** E19 / US-093: an e-CF as UFE holds it — the content that went for signing, and every move since. */
export interface EcfDocumentView {
  id: string;
  saleId: string;
  generation: number;
  encf: string;
  ecfType: string;
  state: EcfState;
  issuedOn: string;
  buyerTaxId: string | null;
  totalMinor: string;
  itbisMinor: string;
  transitions: EcfTransitionView[];
  /** The partner's rejection as it came, and whether UFE can explain its code (FR-208). */
  rejection: { code: string; message: string | null; known: boolean } | null;
  /** FR-203: a code UFE cannot explain is flagged for review — never mapped to a guess. */
  escalated: boolean;
  /** True while the partner is a stand-in: nothing here reached the DGII. */
  simulated: boolean;
  createdAt: string;
}

/** A sale that carries an e-NCF and has no live document yet: one it may be issued from. */
export interface IssuableSale {
  saleId: string;
  reference: string;
  soldOn: string;
  totalMinor: string;
  customerName: string | null;
  /** Why it cannot be issued as it stands, if it cannot. */
  blocker: 'buyer_tax_id_required' | null;
}

@Injectable()
export class EcfService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly taxProfiles: TaxProfileService,
    private readonly partner: EcfPartner,
  ) {}

  async list(userId: string, spaceId: string): Promise<{ documents: EcfDocumentView[]; issuable: IssuableSale[]; simulated: boolean }> {
    await this.business(userId, spaceId, 'ledger.read');
    const rows = await this.db.select().from(ecfDocuments).where(eq(ecfDocuments.spaceId, spaceId)).orderBy(desc(ecfDocuments.createdAt));
    const documents = await this.views(rows);
    const candidates = await this.db
      .select({ id: sales.id, reference: sales.reference, soldOn: sales.soldOn, total: sales.totalMinor, customerName: customers.name, taxId: customers.taxId })
      .from(sales)
      .leftJoin(customers, eq(customers.id, sales.customerId))
      .where(and(eq(sales.spaceId, spaceId), ne(sales.state, 'cancelled'), like(sales.reference, 'E%')))
      .orderBy(desc(sales.soldOn));
    const issuable: IssuableSale[] = [];
    for (const s of candidates) {
      const type = ecfTypeOf(s.reference);
      if (!type) continue;
      // The latest document for the sale decides: none, or a rejected one, leaves it issuable (FR-208).
      const latest = documents.filter((d) => d.saleId === s.id).sort((a, b) => b.generation - a.generation)[0];
      if (latest && latest.state !== 'rejected') continue;
      issuable.push({
        saleId: s.id,
        reference: s.reference,
        soldOn: s.soldOn,
        totalMinor: s.total.toString(),
        customerName: s.customerName,
        blocker: ECF_TYPES_NEEDING_BUYER.includes(type) && !s.taxId ? 'buyer_tax_id_required' : null,
      });
    }
    return { documents, issuable, simulated: !this.partner.live };
  }

  /**
   * US-093: issue the e-CF of a sale already recorded — the revenue is where it was, and the document is
   * built from it. Draft, signed, submitted, then the partner's answer; each move is its own row (FR-198).
   * The same key returns the same document (AC-19.3).
   */
  async issue(actor: User, spaceId: string, idempotencyKey: string, input: { saleId: string }): Promise<EcfDocumentView> {
    await this.business(actor.id, spaceId, 'ledger.post');
    const replay = await this.byKey(spaceId, idempotencyKey);
    if (replay) return (await this.views([replay]))[0]!;

    const [sale] = await this.db
      .select({ id: sales.id, reference: sales.reference, soldOn: sales.soldOn, state: sales.state, total: sales.totalMinor, itbis: sales.itbisMinor, taxId: customers.taxId })
      .from(sales)
      .leftJoin(customers, eq(customers.id, sales.customerId))
      .where(and(eq(sales.spaceId, spaceId), eq(sales.id, input.saleId)));
    if (!sale) throw new AppError(HttpStatus.NOT_FOUND, 'sale_not_found', 'No such sale.');
    if (sale.state === 'cancelled') throw new AppError(HttpStatus.CONFLICT, 'sale_cancelled', 'A cancelled sale is not invoiced.');
    const type = ecfTypeOf(sale.reference);
    if (!type) {
      throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'ecf_needs_encf', 'Give the sale the e-NCF the DGII authorised you; UFE does not make one up.', { reference: sale.reference });
    }
    if (ECF_TYPES_NEEDING_BUYER.includes(type) && !sale.taxId) {
      throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'buyer_tax_id_required', 'This type of e-CF names the buyer by RNC or cédula; add it to the customer.', { ecfType: type });
    }
    const previous = await this.db.select().from(ecfDocuments).where(eq(ecfDocuments.saleId, sale.id)).orderBy(desc(ecfDocuments.generation));
    const last = previous[0];
    if (last) {
      const state = await this.state(last.id);
      if (state !== 'rejected') throw new AppError(HttpStatus.CONFLICT, 'ecf_already_issued', 'This sale already has its e-CF.', { documentId: last.id, state });
    }
    // The issuer is the taxpayer the profile in force on the sale's day names (US-086).
    const profile = await this.taxProfiles.forCalculation(spaceId, sale.soldOn);
    const lines = await this.db.select().from(saleLines).where(eq(saleLines.saleId, sale.id)).orderBy(asc(saleLines.lineNo));
    const content: EcfForPartner = {
      encf: sale.reference,
      ecfType: type,
      issuerTaxId: profile.taxId,
      buyerTaxId: sale.taxId,
      issuedOn: sale.soldOn,
      totalMinor: sale.total.toString(),
      itbisMinor: sale.itbis.toString(),
      lines: lines.map((l) => ({ description: l.description, quantityMilli: l.quantityMilli.toString(), unitPriceMinor: l.unitPriceMinor.toString(), amountMinor: l.amountMinor.toString(), itbisMinor: l.itbisMinor.toString() })),
    };

    let doc: DocumentRow;
    try {
      doc = await this.db.transaction(async (tx) => {
        const now = this.clock.now();
        const [row] = await tx
          .insert(ecfDocuments)
          .values({ spaceId, saleId: sale.id, generation: (last?.generation ?? 0) + 1, encf: sale.reference, ecfType: type, payload: content as unknown as Record<string, unknown>, idempotencyKey, actorUserId: actor.id, createdAt: now })
          .returning();
        await tx.insert(ecfTransitions).values({ spaceId, documentId: row!.id, seq: 1, fromState: null, toState: 'draft', actorKind: 'user', actorUserId: actor.id, createdAt: now });
        return row!;
      });
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      const winner = await this.byKey(spaceId, idempotencyKey);
      if (winner) return (await this.views([winner]))[0]!;
      throw new AppError(HttpStatus.CONFLICT, 'ecf_already_issued', 'This sale already has its e-CF.');
    }

    const signing = await this.partner.sign(content);
    if (!signing.signed) return this.one(spaceId, doc.id);
    await this.move(this.db, doc, 'draft', 'signed', { actorKind: 'user', actorUserId: actor.id });
    const key = submissionKey(doc.id, 1);
    await this.move(this.db, doc, 'signed', 'submitted', { actorKind: 'user', actorUserId: actor.id, attempt: 1, submissionKey: key });
    await this.land(doc, await this.partner.submit(key, content));
    return this.one(spaceId, doc.id);
  }

  async get(userId: string, spaceId: string, id: string): Promise<EcfDocumentView> {
    await this.business(userId, spaceId, 'ledger.read');
    return this.one(spaceId, id);
  }

  /**
   * US-094: ask the partner what became of a submission still waiting for its answer. An answer moves the
   * document, attributed to the partner; no answer leaves it as it is, and says so — nothing is assumed.
   */
  async check(actor: User, spaceId: string, id: string): Promise<{ document: EcfDocumentView; answer: 'accepted' | 'rejected' | 'pending' | 'unreachable' }> {
    await this.business(actor.id, spaceId, 'ledger.post');
    const doc = await this.row(spaceId, id);
    const moves = await this.db.select().from(ecfTransitions).where(eq(ecfTransitions.documentId, doc.id)).orderBy(desc(ecfTransitions.seq));
    const state = moves[0]!.toState;
    if (state !== 'submitted' && state !== 'contingent') {
      throw new AppError(HttpStatus.CONFLICT, 'ecf_not_waiting', 'This document is not waiting for an answer.', { state });
    }
    const key = moves.find((m) => m.toState === 'submitted')?.submissionKey;
    if (!key) throw new AppError(HttpStatus.CONFLICT, 'ecf_not_waiting', 'This document was not submitted yet.', { state });
    const answer = await this.partner.status(key);
    await this.land(doc, answer, state);
    return { document: await this.one(spaceId, doc.id), answer: answer.outcome };
  }

  /** The partner's answer, when it is one, becomes the document's next move. */
  private async land(doc: DocumentRow, answer: PartnerAnswer, from: EcfState = 'submitted'): Promise<void> {
    if (answer.outcome === 'accepted') await this.move(this.db, doc, from, 'accepted', { actorKind: 'partner', partnerReference: answer.reference });
    if (answer.outcome === 'rejected') await this.move(this.db, doc, from, 'rejected', { actorKind: 'partner', partnerReference: answer.reference, code: answer.code, message: answer.message });
  }

  /** AC-19.1: a move the machine does not allow is refused and nothing is recorded. */
  private async move(db: Db, doc: DocumentRow, from: EcfState, to: EcfState, extra: Partial<typeof ecfTransitions.$inferInsert>): Promise<void> {
    const rows = await db.select().from(ecfTransitions).where(eq(ecfTransitions.documentId, doc.id)).orderBy(desc(ecfTransitions.seq)).limit(1);
    const current = rows[0]!;
    if (current.toState !== from || !canTransition(from, to)) {
      throw new AppError(HttpStatus.CONFLICT, 'ecf_transition_refused', 'A document cannot move that way.', { state: current.toState, next: ECF_NEXT[current.toState] });
    }
    try {
      await db.insert(ecfTransitions).values({ spaceId: doc.spaceId, documentId: doc.id, seq: current.seq + 1, fromState: from, toState: to, createdAt: this.clock.now(), actorKind: 'user', ...extra });
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      throw new AppError(HttpStatus.CONFLICT, 'ecf_transition_refused', 'The document moved meanwhile.');
    }
  }

  private async state(documentId: string): Promise<EcfState> {
    const rows = await this.db.select({ to: ecfTransitions.toState }).from(ecfTransitions).where(eq(ecfTransitions.documentId, documentId)).orderBy(desc(ecfTransitions.seq)).limit(1);
    return rows[0]!.to;
  }

  private async byKey(spaceId: string, key: string): Promise<DocumentRow | undefined> {
    const rows = await this.db.select().from(ecfDocuments).where(and(eq(ecfDocuments.spaceId, spaceId), eq(ecfDocuments.idempotencyKey, key)));
    return rows[0];
  }

  private async row(spaceId: string, id: string): Promise<DocumentRow> {
    const rows = await this.db.select().from(ecfDocuments).where(and(eq(ecfDocuments.spaceId, spaceId), eq(ecfDocuments.id, id)));
    if (!rows[0]) throw new AppError(HttpStatus.NOT_FOUND, 'ecf_document_not_found', 'No such document.');
    return rows[0];
  }

  private async one(spaceId: string, id: string): Promise<EcfDocumentView> {
    return (await this.views([await this.row(spaceId, id)]))[0]!;
  }

  private async views(rows: DocumentRow[]): Promise<EcfDocumentView[]> {
    if (rows.length === 0) return [];
    const moves = await this.db.select().from(ecfTransitions).where(inArray(ecfTransitions.documentId, rows.map((r) => r.id))).orderBy(asc(ecfTransitions.seq));
    return rows.map((r) => {
      const mine = moves.filter((m) => m.documentId === r.id);
      const content = r.payload as unknown as EcfForPartner;
      const rejected = mine.find((m) => m.toState === 'rejected');
      const rejection = rejected ? { code: rejected.code ?? '', message: rejected.message, known: rejected.code !== null && isKnownRejection(rejected.code) } : null;
      return {
        id: r.id,
        saleId: r.saleId,
        generation: r.generation,
        encf: r.encf,
        ecfType: r.ecfType,
        state: mine.at(-1)!.toState,
        issuedOn: content.issuedOn,
        buyerTaxId: content.buyerTaxId,
        totalMinor: content.totalMinor,
        itbisMinor: content.itbisMinor,
        transitions: mine.map(transitionView),
        rejection,
        escalated: rejection !== null && !rejection.known,
        simulated: !this.partner.live,
        createdAt: r.createdAt.toISOString(),
      };
    });
  }

  private async business(userId: string, spaceId: string, action: 'ledger.post' | 'ledger.read') {
    const space = await this.spaces.requirePermission(userId, spaceId, action);
    if (space.kind !== 'business') throw new AppError(HttpStatus.BAD_REQUEST, 'business_only', 'An e-CF is issued by a business.');
    return space;
  }
}

/** The e-CF type of a sale's reference, when it is an e-NCF of a type a sale may be issued as. */
function ecfTypeOf(reference: string): EcfSaleType | null {
  const parsed = parseNcf(reference);
  if (!parsed || !('ncf' in parsed) || parsed.ncf.series !== 'E') return null;
  return (ECF_SALE_TYPES as readonly string[]).includes(parsed.ncf.type) ? (parsed.ncf.type as EcfSaleType) : null;
}

function transitionView(t: TransitionRow): EcfTransitionView {
  return { seq: t.seq, from: t.fromState, to: t.toState, actor: t.actorKind, attempt: t.attempt, partnerReference: t.partnerReference, code: t.code, message: t.message, at: t.createdAt.toISOString() };
}
