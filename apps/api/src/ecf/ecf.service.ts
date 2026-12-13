import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { addDays, canTransition, type ContingencyRefusal, ECF_NEXT, ECF_SALE_TYPES, ECF_TYPES_NEEDING_BUYER, type EcfContingencyValues, type EcfSaleType, type EcfState, isKnownRejection, parseNcf, submissionKey } from '@ufe/shared';
import { and, asc, desc, eq, inArray, isNull, like, ne, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { ENV, Env } from '../config/env';
import { customers, ecfDocuments, ecfTransitions, journalEntries, journalLines, saleLines, sales, type User } from '../db/schema';
import { dbRefusal, isUniqueViolation } from '../ledger/ledger.service';
import { RulesService } from '../rules/rules.service';
import { SpacesService } from '../spaces/spaces.service';
import { TaxProfileService } from '../tax-profile/tax-profile.service';
import { EcfPartner, type EcfForPartner, type PartnerAnswer } from './partner';
import { type EcfReconciliation, reconcileEcf } from './reconcile';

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
  /** US-096: a credit note names the document it corrects and why; an invoice lists its credit notes. */
  correctsId: string | null;
  reason: string | null;
  corrections: string[];
  /** FR-205: an accepted invoice against its sale's posted revenue; null until accepted, and on a credit note. */
  reconciliation: Omit<EcfReconciliation, 'documentId' | 'saleId' | 'encf' | 'issuedOn'> | null;
  /** FR-202: issued in contingency, and the rule set that allowed it — shown for good, even once answered. */
  contingency: { ruleSetId: string; at: string } | null;
  /** True while the partner is a stand-in: nothing here reached the DGII. */
  simulated: boolean;
  createdAt: string;
}

export interface EcfList {
  documents: EcfDocumentView[];
  issuable: IssuableSale[];
  simulated: boolean;
  /** False when no e-CF partner is contracted: nothing can be issued, checked or resent. */
  available: boolean;
  /** The signing certificate the partner holds, if any: when it expires, and whether that is past or near. */
  certificate: { expiresOn: string; expired: boolean; expiresSoon: boolean } | null;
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
    private readonly rules: RulesService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  get toleranceMinor(): bigint {
    return BigInt(this.env.ECF_RECONCILIATION_TOLERANCE_MINOR);
  }

  async list(userId: string, spaceId: string): Promise<EcfList> {
    const space = await this.business(userId, spaceId, 'ledger.read');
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
      const latest = documents.filter((d) => d.saleId === s.id && d.correctsId === null).sort((a, b) => b.generation - a.generation)[0];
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
    // FR-204: renewal is surfaced before it stops anything, and plainly once it has.
    const certificate = await this.partner.certificate();
    const today = this.today(space.timezone);
    return {
      documents,
      issuable,
      simulated: !this.partner.live,
      available: this.partner.available,
      certificate: certificate ? { expiresOn: certificate.expiresOn, expired: certificate.expiresOn < today, expiresSoon: certificate.expiresOn >= today && certificate.expiresOn <= addDays(today, 30) } : null,
    };
  }

  /** Production before a partner is contracted (B-02): refuse plainly instead of drafting, signing or going into contingency. */
  private requirePartner(): void {
    if (!this.partner.available) {
      throw new AppError(HttpStatus.SERVICE_UNAVAILABLE, 'ecf_unavailable', 'Electronic invoicing is not available yet: no certified provider is contracted. Nothing was issued.');
    }
  }

  /**
   * US-093: issue the e-CF of a sale already recorded — the revenue is where it was, and the document is
   * built from it. Draft, signed, submitted, then the partner's answer; each move is its own row (FR-198).
   * The same key returns the same document (AC-19.3).
   */
  async issue(actor: User, spaceId: string, idempotencyKey: string, input: { saleId: string }): Promise<EcfDocumentView> {
    const space = await this.business(actor.id, spaceId, 'ledger.post');
    this.requirePartner();
    const replay = await this.byKey(spaceId, idempotencyKey);
    if (replay) {
      // The same request again carries on from where the document stopped; one finished is returned as it is.
      await this.advance(actor, replay, space.timezone);
      return this.one(spaceId, replay.id);
    }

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
    const previous = await this.db.select().from(ecfDocuments).where(and(eq(ecfDocuments.saleId, sale.id), isNull(ecfDocuments.correctsId))).orderBy(desc(ecfDocuments.generation));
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
      if (winner) return this.one(spaceId, winner.id);
      throw new AppError(HttpStatus.CONFLICT, 'ecf_already_issued', 'This sale already has its e-CF.');
    }

    await this.advance(actor, doc, space.timezone);
    return this.one(spaceId, doc.id);
  }

  /**
   * US-096 / FR-207, AC-19.2: revenue already accepted is corrected only by a credit note — a new e-CF (type 34)
   * naming the one it corrects. The accepted document is not touched. For now a credit note is for the whole
   * sale: its revenue is reversed in the same step and the sale is cancelled, so the books and the tax record
   * move together. A rejected credit note is issued again; the reversal is not made twice.
   */
  async correct(actor: User, spaceId: string, originalId: string, idempotencyKey: string, input: { encf: string; reason: string }): Promise<EcfDocumentView> {
    const space = await this.business(actor.id, spaceId, 'ledger.post');
    this.requirePartner();
    const replay = await this.byKey(spaceId, idempotencyKey);
    if (replay) {
      await this.advance(actor, replay, space.timezone);
      return this.one(spaceId, replay.id);
    }
    const original = await this.row(spaceId, originalId);
    if (original.correctsId) throw new AppError(HttpStatus.CONFLICT, 'ecf_not_correctable', 'A credit note is not corrected by another.');
    const state = await this.state(original.id);
    if (state !== 'accepted') throw new AppError(HttpStatus.CONFLICT, 'ecf_not_accepted', 'Only an accepted document is corrected by a credit note; until then it is not revenue the authority holds.', { state });
    const parsed = parseNcf(input.encf);
    if (!parsed || !('ncf' in parsed) || parsed.ncf.series !== 'E' || parsed.ncf.type !== '34') {
      throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'ecf_credit_note_encf', 'A credit note carries an e-NCF of type 34 that the DGII authorised you.');
    }
    const earlier = await this.db.select().from(ecfDocuments).where(eq(ecfDocuments.correctsId, original.id)).orderBy(desc(ecfDocuments.generation));
    const lastNote = earlier[0];
    if (lastNote && (await this.state(lastNote.id)) !== 'rejected') {
      throw new AppError(HttpStatus.CONFLICT, 'ecf_already_corrected', 'This document already has its credit note.', { documentId: lastNote.id });
    }
    const [sale] = await this.db.select().from(sales).where(eq(sales.id, original.saleId));
    if (!sale) throw new AppError(HttpStatus.NOT_FOUND, 'sale_not_found', 'No such sale.');
    if (sale.state !== 'cancelled') {
      if (sale.cogsEntryId) throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'ecf_correction_with_stock', 'Goods returned to stock are not corrected here yet.');
      const whole = (sale.kind === 'cash' && sale.state === 'paid') || (sale.kind === 'credit' && sale.state === 'open');
      if (!whole) throw new AppError(HttpStatus.CONFLICT, 'ecf_correction_needs_unpaid', 'A credit invoice is corrected here only while nothing has been paid on it.', { state: sale.state });
    }
    const today = this.today(space.timezone);
    const profile = await this.taxProfiles.forCalculation(spaceId, today);
    const was = original.payload as unknown as EcfForPartner;
    const content: EcfForPartner & { modifiedEncf: string; reason: string } = { ...was, encf: parsed.ncf.value, ecfType: '34', issuedOn: today, issuerTaxId: profile.taxId, modifiedEncf: original.encf, reason: input.reason };
    let doc: DocumentRow;
    try {
      doc = await this.db.transaction(async (tx) => {
        const now = this.clock.now();
        const [locked] = await tx.select().from(sales).where(eq(sales.id, sale.id)).for('update');
        if (locked!.state !== 'cancelled') {
          if (locked!.state !== sale.state) throw new AppError(HttpStatus.CONFLICT, 'ecf_correction_needs_unpaid', 'The sale changed meanwhile.', { state: locked!.state });
          const lines = await tx.select().from(journalLines).where(eq(journalLines.entryId, sale.entryId)).orderBy(asc(journalLines.lineNo));
          const [entry] = await tx
            .insert(journalEntries)
            .values({
              spaceId,
              entryDate: today,
              description: `Nota de crédito ${parsed.ncf.value} · ${sale.reference}`,
              currency: space.functionalCurrency,
              source: 'correction',
              idempotencyKey: `ecf-credit-note:${original.id}`,
              requestHash: createHash('sha256').update(`${original.id}:${sale.entryId}`).digest('hex'),
              actorUserId: actor.id,
              reversesEntryId: sale.entryId,
              reversalReason: 'other',
              reversalNote: `Nota de crédito ${parsed.ncf.value}: ${input.reason}`.slice(0, 500),
              createdAt: now,
            })
            .returning({ id: journalEntries.id });
          await tx.insert(journalLines).values(
            lines.map((l) => ({ entryId: entry!.id, lineNo: l.lineNo, accountId: l.accountId, direction: l.direction === 'debit' ? ('credit' as const) : ('debit' as const), amountMinor: l.amountMinor, foreignAmountMinor: l.foreignAmountMinor })),
          );
          await tx.update(sales).set({ state: 'cancelled' }).where(eq(sales.id, sale.id));
        }
        const [row] = await tx
          .insert(ecfDocuments)
          .values({
            spaceId,
            saleId: sale.id,
            generation: (lastNote?.generation ?? 0) + 1,
            encf: parsed.ncf.value,
            ecfType: '34',
            correctsId: original.id,
            reason: input.reason,
            payload: content as unknown as Record<string, unknown>,
            idempotencyKey,
            actorUserId: actor.id,
            createdAt: now,
          })
          .returning();
        await tx.insert(ecfTransitions).values({ spaceId, documentId: row!.id, seq: 1, fromState: null, toState: 'draft', actorKind: 'user', actorUserId: actor.id, createdAt: now });
        return row!;
      });
    } catch (err) {
      if (err instanceof AppError) throw err;
      if (isUniqueViolation(err)) {
        const winner = await this.byKey(spaceId, idempotencyKey);
        if (winner) return this.one(spaceId, winner.id);
        throw new AppError(HttpStatus.CONFLICT, 'ecf_already_corrected', 'This document already has its credit note.');
      }
      throw dbRefusal(err) ?? err;
    }
    await this.advance(actor, doc, space.timezone);
    return this.one(spaceId, doc.id);
  }

  /** US-095: carry on a document that stopped as a draft (or signed) — after a renewal, or once the authority is back. */
  async continue(actor: User, spaceId: string, id: string): Promise<EcfDocumentView> {
    const space = await this.business(actor.id, spaceId, 'ledger.post');
    this.requirePartner();
    const doc = await this.row(spaceId, id);
    const state = await this.state(doc.id);
    if (state !== 'draft' && state !== 'signed') throw new AppError(HttpStatus.CONFLICT, 'ecf_not_draft', 'Only a draft carries on.', { state });
    await this.advance(actor, doc, space.timezone);
    return this.one(spaceId, doc.id);
  }

  /**
   * US-095: as far as the document can go now. FR-204: an expired certificate stops it before signing, and
   * the draft is kept. AC-19.4/19.5: when the authority cannot be reached, it is issued in contingency only
   * if a rule set in force allows it for the type — labelled, queued, and resent later; otherwise it is
   * refused with the reason and the draft is kept.
   */
  private async advance(actor: User, doc: DocumentRow, timezone: string): Promise<void> {
    const content = doc.payload as unknown as EcfForPartner;
    const today = this.today(timezone);
    let state = await this.state(doc.id);
    let unreachable = false;
    if (state === 'draft') {
      const certificate = await this.partner.certificate();
      if (certificate && certificate.expiresOn < today) throw certificateExpired(doc.id, certificate.expiresOn);
      if (!(await this.partner.reachable())) {
        const contingency = await this.contingency(doc.ecfType, today);
        if ('refusal' in contingency) {
          throw new AppError(HttpStatus.SERVICE_UNAVAILABLE, 'ecf_partner_unreachable', 'The authority cannot be reached and contingency is not allowed for this document; the draft is kept.', {
            documentId: doc.id,
            contingency: contingency.refusal,
          });
        }
        unreachable = true;
      }
      const signing = await this.partner.sign(content);
      if (!signing.signed) throw certificateExpired(doc.id, signing.expiredOn);
      await this.move(this.db, doc, 'draft', 'signed', { actorKind: 'user', actorUserId: actor.id });
      state = 'signed';
    }
    if (state !== 'signed') return;
    const key = submissionKey(doc.id, 1);
    await this.move(this.db, doc, 'signed', 'submitted', { actorKind: 'user', actorUserId: actor.id, attempt: 1, submissionKey: key });
    const answer: PartnerAnswer = unreachable ? { outcome: 'unreachable' } : await this.partner.submit(key, content);
    if (answer.outcome !== 'unreachable') return this.land(doc, answer);
    // Not reached: contingent if the rules allow it; otherwise it stays submitted, to be asked about again.
    const contingency = await this.contingency(doc.ecfType, today);
    if ('ruleSetId' in contingency) await this.move(this.db, doc, 'submitted', 'contingent', { actorKind: 'user', actorUserId: actor.id, ruleSetId: contingency.ruleSetId });
  }

  /** FR-202: the rule set in force that allows contingency for this type, or why none does. */
  private async contingency(ecfType: string, day: string): Promise<{ ruleSetId: string } | { refusal: ContingencyRefusal }> {
    let set: Awaited<ReturnType<RulesService['forCalculation']>>;
    try {
      set = await this.rules.forCalculation('ecf_contingency', day);
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      return { refusal: errorCode(err) === 'rule_set_missing' ? 'no_rule_set' : 'rule_set_not_current' };
    }
    const values = set.values as unknown as EcfContingencyValues;
    if (values.permitted !== true) return { refusal: 'not_permitted' };
    if (!Array.isArray(values.types) || !values.types.includes(ecfType)) return { refusal: 'type_not_permitted' };
    return { ruleSetId: set.id };
  }

  /** The daily run: every contingent document is sent again under its own key; answers land, the rest wait. */
  async resendContingent(): Promise<{ resent: number; answered: number; waiting: number }> {
    if (!this.partner.available) return { resent: 0, answered: 0, waiting: 0 };
    const latest = await this.db.execute<{ document_id: string }>(
      sql`select document_id from (select distinct on (document_id) document_id, to_state from ecf_transitions order by document_id, seq desc) t where to_state = 'contingent'`,
    );
    let answered = 0;
    for (const { document_id } of latest.rows) {
      const [doc] = await this.db.select().from(ecfDocuments).where(eq(ecfDocuments.id, document_id));
      if (await this.resend(doc!)) answered++;
    }
    return { resent: latest.rows.length, answered, waiting: latest.rows.length - answered };
  }

  /** A contingent document sent again with the key it was first given (FR-200): the partner sees it once. */
  private async resend(doc: DocumentRow): Promise<boolean> {
    if (!(await this.partner.reachable())) return false;
    const answer = await this.partner.submit(submissionKey(doc.id, 1), doc.payload as unknown as EcfForPartner);
    await this.land(doc, answer, 'contingent');
    return answer.outcome === 'accepted' || answer.outcome === 'rejected';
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
    this.requirePartner();
    const doc = await this.row(spaceId, id);
    const moves = await this.db.select().from(ecfTransitions).where(eq(ecfTransitions.documentId, doc.id)).orderBy(desc(ecfTransitions.seq));
    const state = moves[0]!.toState;
    if (state !== 'submitted' && state !== 'contingent') {
      throw new AppError(HttpStatus.CONFLICT, 'ecf_not_waiting', 'This document is not waiting for an answer.', { state });
    }
    const key = moves.find((m) => m.toState === 'submitted')?.submissionKey;
    if (!key) throw new AppError(HttpStatus.CONFLICT, 'ecf_not_waiting', 'This document was not submitted yet.', { state });
    // A contingent document never reached the partner: it is sent again. A submitted one is asked about.
    const answer: PartnerAnswer =
      state === 'contingent' ? ((await this.partner.reachable()) ? await this.partner.submit(key, doc.payload as unknown as EcfForPartner) : { outcome: 'unreachable' }) : await this.partner.status(key);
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
    const spaceIds = [...new Set(rows.map((r) => r.spaceId))];
    const reconciled = (await Promise.all(spaceIds.map((id) => reconcileEcf(this.db, id, this.toleranceMinor)))).flat();
    const corrections = await this.db
      .select({ id: ecfDocuments.id, correctsId: ecfDocuments.correctsId })
      .from(ecfDocuments)
      .where(inArray(ecfDocuments.correctsId, rows.map((r) => r.id)))
      .orderBy(asc(ecfDocuments.generation));
    return rows.map((r) => {
      const rec = reconciled.find((x) => x.documentId === r.id);
      const mine = moves.filter((m) => m.documentId === r.id);
      const content = r.payload as unknown as EcfForPartner;
      const rejected = mine.find((m) => m.toState === 'rejected');
      const contingentMove = mine.find((m) => m.toState === 'contingent');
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
        correctsId: r.correctsId,
        reason: r.reason,
        corrections: corrections.filter((c) => c.correctsId === r.id).map((c) => c.id),
        reconciliation: rec ? { documentMinor: rec.documentMinor, postedMinor: rec.postedMinor, varianceMinor: rec.varianceMinor, matched: rec.matched } : null,
        contingency: contingentMove ? { ruleSetId: contingentMove.ruleSetId!, at: contingentMove.createdAt.toISOString() } : null,
        simulated: !this.partner.live,
        createdAt: r.createdAt.toISOString(),
      };
    });
  }

  private today(timezone: string): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(this.clock.now());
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

function certificateExpired(documentId: string, expiredOn: string): AppError {
  return new AppError(HttpStatus.CONFLICT, 'ecf_certificate_expired', 'The signing certificate has expired: renew it, then carry on. The draft is kept.', { documentId, expiredOn });
}

function errorCode(err: AppError): string | undefined {
  return (err.getResponse() as { error?: { code?: string } }).error?.code;
}

function transitionView(t: TransitionRow): EcfTransitionView {
  return { seq: t.seq, from: t.fromState, to: t.toState, actor: t.actorKind, attempt: t.attempt, partnerReference: t.partnerReference, code: t.code, message: t.message, at: t.createdAt.toISOString() };
}
