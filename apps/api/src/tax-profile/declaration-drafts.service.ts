import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { formatTaxId, type Locale, periodEnd } from '@ufe/shared';
import { and, desc, eq, gte, inArray, isNotNull, lte, ne, sql } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { attachments, attachmentVersions, declarationDrafts, documents, suppliers, supplierBills, type User } from '../db/schema';
import { textPdf, type PdfLine } from '../documents/text-pdf';
import { isUniqueViolation } from '../ledger/ledger.service';
import { SpacesService } from '../spaces/spaces.service';
import { type ItbisEstimate, TaxEstimateService } from './tax-estimate.service';

type DraftRow = typeof declarationDrafts.$inferSelect;

/** FR-191: one supporting document, attached or missing, named so a person can find it. */
export interface EvidenceItem {
  kind: 'supplier_bill';
  id: string;
  supplier: string;
  reference: string | null;
  date: string;
  itbisMinor: string;
  /** The files attached to its entry; empty when it is missing. */
  files: string[];
}

export interface DeclarationDraftView {
  id: string;
  /** FR-189: always a draft — not a filing, not submitted, not advice. */
  kind: 'draft';
  notAFiling: true;
  obligation: 'it1';
  period: string;
  estimate: ItbisEstimate;
  evidence: { attached: EvidenceItem[]; missing: EvidenceItem[] };
  /** FR-190: the versions every figure was drawn from. */
  ruleSets: { domain: string; id: string; version: number; title: string; signed: boolean }[];
  createdAt: string;
}

/** FR-189 / FR-192: what the exports say on their face, in the reader's language. */
type LabelKey = 'high' | 'medium' | 'low' | 'unreconciled' | 'bills_without_document' | 'imported_entries' | 'taxpayer' | 'profile' | 'charged' | 'paid' | 'difference' | 'base' | 'confidence' | 'reasons' | 'rules' | 'attached' | 'missing' | 'none' | 'made' | 'unsigned' | 'signed';
const FACE: Record<Locale, { header: string; title: string; notice: string[]; labels: Record<LabelKey, string> }> = {
  es: {
    header: 'BORRADOR — No es una declaración presentada, no se envió a la DGII y no es asesoría.',
    title: 'Borrador del IT-1 · período {period}',
    notice: [
      'Este documento es un borrador preparado por UFE a partir de tus registros. No es una declaración presentada ni enviada a la DGII, y no es asesoría fiscal.',
      'Preséntalo tú mismo en la Oficina Virtual de la DGII o entrégalo a un profesional para que lo revise.',
    ],
    labels: {
      taxpayer: 'Contribuyente', profile: 'Perfil fiscal desde', charged: 'ITBIS cobrado en ventas', paid: 'ITBIS pagado en compras', difference: 'Diferencia',
      base: 'Base', confidence: 'Confianza', reasons: 'Lo que falta en los registros', rules: 'Versiones de las reglas usadas', attached: 'Documentos adjuntos', missing: 'Documentos que faltan',
      none: 'Ninguno', made: 'Preparado el', unsigned: 'sin firma de revisor', signed: 'firmada',
      high: 'alta', medium: 'media', low: 'baja', unreconciled: 'Cuentas de banco sin conciliar', bills_without_document: 'Facturas de proveedor con ITBIS sin documento', imported_entries: 'Asientos importados sin revisar',
    },
  },
  en: {
    header: 'DRAFT — Not a filed return, not submitted to the DGII, and not advice.',
    title: 'IT-1 draft · period {period}',
    notice: [
      'This document is a draft prepared by UFE from your records. It is not a return filed or sent to the DGII, and it is not tax advice.',
      'File it yourself at the DGII Oficina Virtual or give it to a professional to review.',
    ],
    labels: {
      taxpayer: 'Taxpayer', profile: 'Tax profile from', charged: 'ITBIS charged on sales', paid: 'ITBIS paid on purchases', difference: 'Difference',
      base: 'Base', confidence: 'Confidence', reasons: 'What the records are missing', rules: 'Rule versions used', attached: 'Documents attached', missing: 'Documents missing',
      none: 'None', made: 'Prepared on', unsigned: 'not signed by a reviewer', signed: 'signed',
      high: 'high', medium: 'medium', low: 'low', unreconciled: 'Bank accounts not reconciled', bills_without_document: 'Supplier bills with ITBIS and no document', imported_entries: 'Imported entries not reviewed',
    },
  },
  fr: {
    header: 'BROUILLON — Pas une déclaration déposée, pas envoyée à la DGII, et pas un conseil.',
    title: 'Brouillon de l’IT-1 · période {period}',
    notice: [
      'Ce document est un brouillon préparé par UFE à partir de vos écritures. Ce n’est pas une déclaration déposée ni envoyée à la DGII, et ce n’est pas un conseil fiscal.',
      'Déposez-le vous-même dans l’Oficina Virtual de la DGII ou confiez-le à un professionnel pour revue.',
    ],
    labels: {
      taxpayer: 'Contribuable', profile: 'Profil fiscal depuis', charged: 'ITBIS facturé sur les ventes', paid: 'ITBIS payé sur les achats', difference: 'Différence',
      base: 'Base', confidence: 'Confiance', reasons: 'Ce qui manque dans les écritures', rules: 'Versions des règles utilisées', attached: 'Documents joints', missing: 'Documents manquants',
      none: 'Aucun', made: 'Préparé le', unsigned: 'sans signature de réviseur', signed: 'signée',
      high: 'élevée', medium: 'moyenne', low: 'faible', unreconciled: 'Comptes bancaires non rapprochés', bills_without_document: 'Factures fournisseur avec ITBIS sans document', imported_entries: 'Écritures importées non revues',
    },
  },
};

/**
 * E18 / US-091: a declaration draft with its evidence, made from the IT-1 estimate. It is a document the
 * taxpayer files themself or hands to a professional; UFE has no route that submits anything (AC-18.4).
 */
@Injectable()
export class DeclarationDraftsService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly estimates: TaxEstimateService,
  ) {}

  async create(actor: User, spaceId: string, idempotencyKey: string, input: { obligation: 'it1'; period: string }): Promise<DeclarationDraftView> {
    await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    const replay = await this.byKey(spaceId, idempotencyKey);
    if (replay) return view(replay);
    // The estimate is gated as any calculation is (US-086, AC-17.5).
    const estimate = await this.estimates.itbis(actor.id, spaceId, input.period);
    const evidence = await this.evidence(spaceId, input.period);
    try {
      const [row] = await this.db
        .insert(declarationDrafts)
        .values({
          spaceId,
          obligation: input.obligation,
          period: input.period,
          profileId: estimate.basis.profile.id,
          itbisRuleSetId: estimate.basis.itbis.id,
          deadlinesRuleSetId: estimate.basis.deadlines?.id ?? null,
          snapshot: { estimate, evidence } as unknown as Record<string, unknown>,
          idempotencyKey,
          actorUserId: actor.id,
          createdAt: this.clock.now(),
        })
        .returning();
      return view(row!);
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      return view((await this.byKey(spaceId, idempotencyKey))!);
    }
  }

  async list(userId: string, spaceId: string): Promise<DeclarationDraftView[]> {
    await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const rows = await this.db.select().from(declarationDrafts).where(eq(declarationDrafts.spaceId, spaceId)).orderBy(desc(declarationDrafts.createdAt));
    return rows.map(view);
  }

  async get(userId: string, spaceId: string, id: string): Promise<DeclarationDraftView> {
    await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    return view(await this.row(spaceId, id));
  }

  /** FR-192: the structured file for a preparer, labelled a draft at its top level. */
  async json(userId: string, spaceId: string, id: string): Promise<Record<string, unknown>> {
    const d = await this.get(userId, spaceId, id);
    return { format: 'ufe-declaration-draft', formatVersion: 1, ...FACE_FIELDS, draft: d };
  }

  /** FR-192, AC-18.1: the PDF for a professional — the not-a-filing statement on every page, the rule versions listed. */
  async pdf(userId: string, spaceId: string, id: string, locale: Locale): Promise<Buffer> {
    const d = await this.get(userId, spaceId, id);
    const f = FACE[locale];
    const L = f.labels;
    const money = (minor: string) => {
      const n = BigInt(minor);
      const abs = n < 0n ? -n : n;
      const whole = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
      return `${n < 0n ? '-' : ''}RD$${whole}.${(abs % 100n).toString().padStart(2, '0')}`;
    };
    const e = d.estimate;
    const lines: PdfLine[] = [
      { text: f.title.replace('{period}', d.period), size: 16, bold: true },
      ...f.notice.map((text, i) => ({ text, gap: i === 0 ? 6 : 2 })),
      { text: `${L.taxpayer}: RNC ${formatTaxId(e.basis.profile.taxId)} · ${L.profile} ${e.basis.profile.effectiveFrom}`, gap: 10 },
      { text: `${L.made} ${d.createdAt.slice(0, 10)}` },
      { text: L.base, bold: true, size: 12, gap: 12 },
      ...[...e.base.charged.map((l) => ({ l, side: L.charged })), ...e.base.paid.map((l) => ({ l, side: L.paid }))].map(({ l, side }) => ({
        text: `${side} · ${l.rateBp / 100}%: ${money(l.netMinor)} > ${money(l.itbisMinor)} (${l.documents})`,
      })),
      { text: `${L.charged}: ${money(e.result.chargedMinor)}`, gap: 8 },
      { text: `${L.paid}: ${money(e.result.paidMinor)}` },
      { text: `${L.difference}: ${money(e.result.differenceMinor)}`, bold: true },
      { text: `${L.confidence}: ${L[e.confidence.level]}`, bold: true, size: 12, gap: 12 },
      ...(e.confidence.reasons.length ? [{ text: L.reasons }, ...e.confidence.reasons.map((r) => ({ text: `• ${L[r.code]}: ${'count' in r ? r.count : r.accounts.length}` }))] : []),
      { text: L.rules, bold: true, size: 12, gap: 12 },
      ...d.ruleSets.map((r) => ({ text: `• ${r.title} — v${r.version} (${r.signed ? L.signed : L.unsigned})` })),
      { text: L.attached, bold: true, size: 12, gap: 12 },
      ...(d.evidence.attached.length ? d.evidence.attached.map((x) => ({ text: `• ${x.supplier} ${x.reference ?? ''} ${x.date}: ${x.files.join(', ')}` })) : [{ text: L.none }]),
      { text: L.missing, bold: true, size: 12, gap: 12 },
      ...(d.evidence.missing.length ? d.evidence.missing.map((x) => ({ text: `• ${x.supplier} ${x.reference ?? ''} ${x.date} (${money(x.itbisMinor)})` })) : [{ text: L.none }]),
    ];
    return textPdf(f.header, lines);
  }

  /** FR-191: each supplier bill with ITBIS in the period — attached when its entry carries a file, else missing. */
  private async evidence(spaceId: string, period: string): Promise<DeclarationDraftView['evidence']> {
    const bills = await this.db
      .select({ id: supplierBills.id, entryId: supplierBills.entryId, reference: supplierBills.reference, date: supplierBills.billedOn, itbis: supplierBills.itbisMinor, supplier: suppliers.name })
      .from(supplierBills)
      .innerJoin(suppliers, eq(suppliers.id, supplierBills.supplierId))
      .where(and(eq(supplierBills.spaceId, spaceId), gte(supplierBills.billedOn, `${period}-01`), lte(supplierBills.billedOn, periodEnd(period)), ne(supplierBills.state, 'cancelled'), sql`${supplierBills.itbisMinor} > 0`));
    const files = bills.length
      ? await this.db
          .select({ entryId: attachments.entryId, filename: documents.filename })
          .from(attachments)
          .innerJoin(attachmentVersions, eq(attachmentVersions.attachmentId, attachments.id))
          .innerJoin(documents, eq(documents.id, attachmentVersions.documentId))
          .where(and(isNotNull(attachments.entryId), inArray(attachments.entryId, bills.map((b) => b.entryId))))
      : [];
    const bare = bills.length
      ? new Set((await this.db.select({ id: attachments.entryId }).from(attachments).where(inArray(attachments.entryId, bills.map((b) => b.entryId)))).map((r) => r.id))
      : new Set<string | null>();
    const items = bills
      .map((b) => ({
        kind: 'supplier_bill' as const,
        id: b.id,
        supplier: b.supplier,
        reference: b.reference,
        date: b.date,
        itbisMinor: b.itbis.toString(),
        files: [...new Set(files.filter((f) => f.entryId === b.entryId).map((f) => f.filename))],
        attached: bare.has(b.entryId),
      }))
      .sort((a, b) => a.date.localeCompare(b.date) || a.supplier.localeCompare(b.supplier, 'es'));
    const strip = ({ attached: _a, ...rest }: (typeof items)[number]): EvidenceItem => rest;
    return { attached: items.filter((i) => i.attached).map(strip), missing: items.filter((i) => !i.attached).map(strip) };
  }

  private async row(spaceId: string, id: string): Promise<DraftRow> {
    const [row] = await this.db.select().from(declarationDrafts).where(and(eq(declarationDrafts.spaceId, spaceId), eq(declarationDrafts.id, id)));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'declaration_draft_not_found', 'No such draft.');
    return row;
  }

  private async byKey(spaceId: string, key: string): Promise<DraftRow | undefined> {
    const [row] = await this.db.select().from(declarationDrafts).where(and(eq(declarationDrafts.spaceId, spaceId), eq(declarationDrafts.idempotencyKey, key)));
    return row;
  }
}

/** FR-189 on the structured file: what it is, in words a preparer's software and a person both read. */
const FACE_FIELDS = { kind: 'draft', notAFiling: true, submitted: false, advice: false, statement: FACE.es.header } as const;

function view(r: DraftRow): DeclarationDraftView {
  const snap = r.snapshot as unknown as { estimate: ItbisEstimate; evidence: DeclarationDraftView['evidence'] };
  const e = snap.estimate;
  return {
    id: r.id,
    kind: 'draft',
    notAFiling: true,
    obligation: 'it1',
    period: r.period,
    estimate: e,
    evidence: snap.evidence,
    ruleSets: [
      { domain: 'itbis', ...e.basis.itbis },
      ...(e.basis.deadlines ? [{ domain: 'tax_deadlines', ...e.basis.deadlines }] : []),
    ].map((x) => ({ domain: x.domain, id: x.id, version: x.version, title: x.title, signed: x.signed })),
    createdAt: r.createdAt.toISOString(),
  };
}
