import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { Asset, AssetCategory, assets, AssetValuation, assetValuations, documents, User, ValuationBasis, valuationEvidence } from '../db/schema';
import { checkUpload, storeDocument, Upload } from '../documents/store';
import { isUniqueViolation } from '../ledger/ledger.service';
import { SpacesService } from '../spaces/spaces.service';

export interface ValuationInput {
  amountMinor: string;
  /** Defaults to today in the space's time zone. */
  valuedOn?: string;
  basis: ValuationBasis;
  note?: string;
}

export interface AssetInput {
  description: string;
  category: AssetCategory;
  acquiredOn: string;
  costMinor?: string;
  note?: string;
  /** A first valuation, recorded with the asset. Without one the asset is unvalued (FR-067). */
  valuation?: ValuationInput;
}

export interface AssetEdit {
  description?: string;
  category?: AssetCategory;
  acquiredOn?: string;
  costMinor?: string | null;
  note?: string | null;
}

/**
 * FR-066: how an asset counts. `valued` rests on a document or an appraisal, `estimated` on the
 * owner's word, and `unvalued` has no valuation at all — it is shown as such, never as zero (FR-067).
 */
export type AssetStanding = 'valued' | 'estimated' | 'unvalued';

export interface ValuationView {
  id: string;
  valuedOn: string;
  amountMinor: string;
  basis: ValuationBasis;
  note: string | null;
  evidence: { documentId: string; filename: string; contentType: string }[];
  createdAt: string;
}

export interface AssetView {
  id: string;
  description: string;
  category: AssetCategory;
  acquiredOn: string;
  costMinor: string | null;
  note: string | null;
  /** US-032: the day it stopped being owned; null while it is. */
  disposedOn: string | null;
  disposalNote: string | null;
  standing: AssetStanding;
  /** The latest valuation by date; null when there is none — never a zero in its place. */
  current: ValuationView | null;
  /** Every valuation, newest first. */
  valuations: ValuationView[];
  createdAt: string;
}

export interface AssetRegister {
  /** Owned ones first, then those disposed of. */
  assets: AssetView[];
  /** Over what is owned today: a disposed asset no longer counts. */
  counts: Record<AssetStanding, number> & { total: number };
}

/** The standing a valuation basis gives an asset. */
export function standingOf(current: { basis: ValuationBasis } | null): AssetStanding {
  if (!current) return 'unvalued';
  return current.basis === 'estimate' ? 'estimated' : 'valued';
}

/**
 * US-031 / FR-064, FR-065: the register of what is owned outside money accounts, each with dated
 * valuations that say on what they rest, so a worth is evidence rather than memory.
 */
@Injectable()
export class AssetsService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
  ) {}

  async create(actor: User, spaceId: string, idempotencyKey: string, input: AssetInput): Promise<AssetView> {
    const space = await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    const today = this.today(space);
    const [replay] = await this.db.select().from(assets).where(and(eq(assets.spaceId, spaceId), eq(assets.idempotencyKey, idempotencyKey)));
    if (replay) return (await this.views([replay]))[0]!;
    if (input.acquiredOn > today) throw new AppError(HttpStatus.BAD_REQUEST, 'acquired_in_future', 'An asset is acquired today or before.');
    if (input.valuation) this.checkValuationDate(input.valuation.valuedOn ?? today, input.acquiredOn, today);
    try {
      const id = await this.db.transaction(async (tx) => {
        const now = this.clock.now();
        const [row] = await tx
          .insert(assets)
          .values({
            spaceId,
            description: input.description,
            category: input.category,
            acquiredOn: input.acquiredOn,
            costMinor: input.costMinor === undefined ? null : BigInt(input.costMinor),
            note: input.note ?? null,
            actorUserId: actor.id,
            idempotencyKey,
            createdAt: now,
            updatedAt: now,
          })
          .returning({ id: assets.id });
        if (input.valuation) {
          await tx.insert(assetValuations).values(this.valuationRow(row!.id, actor, `${idempotencyKey}:first`, input.valuation, today, now));
        }
        return row!.id;
      });
      return this.get(actor.id, spaceId, id);
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      const [winner] = await this.db.select().from(assets).where(and(eq(assets.spaceId, spaceId), eq(assets.idempotencyKey, idempotencyKey)));
      return (await this.views([winner!]))[0]!;
    }
  }

  async list(userId: string, spaceId: string): Promise<AssetRegister> {
    await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const rows = await this.db.select().from(assets).where(eq(assets.spaceId, spaceId)).orderBy(asc(assets.acquiredOn), asc(assets.createdAt));
    const views = await this.views(rows);
    const owned = views.filter((v) => v.disposedOn === null);
    const counts = { valued: 0, estimated: 0, unvalued: 0, total: owned.length };
    for (const v of owned) counts[v.standing] += 1;
    return { assets: [...owned, ...views.filter((v) => v.disposedOn !== null)], counts };
  }

  async get(userId: string, spaceId: string, assetId: string): Promise<AssetView> {
    await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    return (await this.views([await this.asset(spaceId, assetId)]))[0]!;
  }

  /** Corrects what the asset is; its worth changes only through a new valuation. */
  async edit(actor: User, spaceId: string, assetId: string, input: AssetEdit): Promise<AssetView> {
    const space = await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    const asset = await this.asset(spaceId, assetId);
    if (input.acquiredOn !== undefined) {
      if (input.acquiredOn > this.today(space)) throw new AppError(HttpStatus.BAD_REQUEST, 'acquired_in_future', 'An asset is acquired today or before.');
      const [earliest] = await this.db
        .select({ valuedOn: assetValuations.valuedOn })
        .from(assetValuations)
        .where(eq(assetValuations.assetId, asset.id))
        .orderBy(asc(assetValuations.valuedOn))
        .limit(1);
      if (asset.disposedOn && asset.disposedOn < input.acquiredOn) {
        throw new AppError(HttpStatus.BAD_REQUEST, 'disposed_before_acquired', 'It was disposed of before that date.', { disposedOn: asset.disposedOn });
      }
      if (earliest && earliest.valuedOn < input.acquiredOn) {
        throw new AppError(HttpStatus.BAD_REQUEST, 'valuation_before_acquired', 'It was valued before that date, so it was owned by then.', {
          valuedOn: earliest.valuedOn,
        });
      }
    }
    await this.db
      .update(assets)
      .set({
        ...(input.description === undefined ? {} : { description: input.description }),
        ...(input.category === undefined ? {} : { category: input.category }),
        ...(input.acquiredOn === undefined ? {} : { acquiredOn: input.acquiredOn }),
        ...(input.costMinor === undefined ? {} : { costMinor: input.costMinor === null ? null : BigInt(input.costMinor) }),
        ...(input.note === undefined ? {} : { note: input.note }),
        updatedAt: this.clock.now(),
      })
      .where(eq(assets.id, asset.id));
    return this.get(actor.id, spaceId, assetId);
  }

  /** FR-065: a new dated valuation with its basis. The latest by date becomes the current value. */
  async value(actor: User, spaceId: string, assetId: string, idempotencyKey: string, input: ValuationInput): Promise<AssetView> {
    const space = await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    const asset = await this.asset(spaceId, assetId);
    const today = this.today(space);
    if (asset.disposedOn) throw new AppError(HttpStatus.CONFLICT, 'asset_disposed', 'It is no longer owned; restore it to value it again.');
    const [replay] = await this.db
      .select({ id: assetValuations.id })
      .from(assetValuations)
      .where(and(eq(assetValuations.assetId, asset.id), eq(assetValuations.idempotencyKey, idempotencyKey)));
    if (!replay) {
      this.checkValuationDate(input.valuedOn ?? today, asset.acquiredOn, today);
      await this.db
        .insert(assetValuations)
        .values(this.valuationRow(asset.id, actor, idempotencyKey, input, today, this.clock.now()))
        .onConflictDoNothing();
    }
    return this.get(actor.id, spaceId, assetId);
  }

  /** FR-065: attaches the document a valuation rests on. The same file twice is one document. */
  async attachEvidence(actor: User, spaceId: string, assetId: string, valuationId: string, upload: Upload): Promise<AssetView> {
    await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    const asset = await this.asset(spaceId, assetId);
    const [valuation] = await this.db
      .select({ id: assetValuations.id })
      .from(assetValuations)
      .where(and(eq(assetValuations.id, valuationId), eq(assetValuations.assetId, asset.id)));
    if (!valuation) throw new AppError(HttpStatus.NOT_FOUND, 'valuation_not_found', 'No valuation with this id for the asset.');
    const file = checkUpload(upload, 'avaluo');
    await this.db.transaction(async (tx) => {
      const documentId = await storeDocument(tx, spaceId, actor.id, this.clock.now(), file);
      await tx.insert(valuationEvidence).values({ valuationId, documentId, actorUserId: actor.id, attachedAt: this.clock.now() }).onConflictDoNothing();
    });
    return this.get(actor.id, spaceId, assetId);
  }

  /**
   * US-032: sold, given away or lost on a date. From that day the asset leaves net worth; it and its
   * valuations stay in the register as history.
   */
  async dispose(actor: User, spaceId: string, assetId: string, input: { disposedOn?: string; note?: string }): Promise<AssetView> {
    const space = await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    const asset = await this.asset(spaceId, assetId);
    const today = this.today(space);
    const on = input.disposedOn ?? today;
    if (asset.disposedOn) throw new AppError(HttpStatus.CONFLICT, 'already_disposed', 'It was already disposed of.', { disposedOn: asset.disposedOn });
    if (on > today) throw new AppError(HttpStatus.BAD_REQUEST, 'disposed_in_future', 'An asset is disposed of today or before.');
    if (on < asset.acquiredOn) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'disposed_before_acquired', 'It cannot leave before it was acquired.', { acquiredOn: asset.acquiredOn });
    }
    await this.db
      .update(assets)
      .set({ disposedOn: on, disposalNote: input.note ?? null, updatedAt: this.clock.now() })
      .where(and(eq(assets.id, asset.id), isNull(assets.disposedOn)));
    return this.get(actor.id, spaceId, assetId);
  }

  /** Undoes a disposal recorded by mistake: the asset is owned again. */
  async restore(actor: User, spaceId: string, assetId: string): Promise<AssetView> {
    await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    const asset = await this.asset(spaceId, assetId);
    if (!asset.disposedOn) throw new AppError(HttpStatus.CONFLICT, 'not_disposed', 'It is still owned.');
    await this.db.update(assets).set({ disposedOn: null, disposalNote: null, updatedAt: this.clock.now() }).where(eq(assets.id, asset.id));
    return this.get(actor.id, spaceId, assetId);
  }

  // ---------------------------------------------------------------------------------------------

  private valuationRow(assetId: string, actor: User, idempotencyKey: string, input: ValuationInput, today: string, now: Date) {
    return {
      assetId,
      valuedOn: input.valuedOn ?? today,
      amountMinor: BigInt(input.amountMinor),
      basis: input.basis,
      note: input.note ?? null,
      actorUserId: actor.id,
      idempotencyKey,
      createdAt: now,
    };
  }

  private checkValuationDate(valuedOn: string, acquiredOn: string, today: string): void {
    if (valuedOn > today) throw new AppError(HttpStatus.BAD_REQUEST, 'valuation_in_future', 'A valuation is of today or a day before.');
    if (valuedOn < acquiredOn) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'valuation_before_acquired', 'An asset is valued from the day it was acquired.', { acquiredOn });
    }
  }

  private async asset(spaceId: string, assetId: string): Promise<Asset> {
    const [row] = await this.db.select().from(assets).where(and(eq(assets.id, assetId), eq(assets.spaceId, spaceId)));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'asset_not_found', 'No asset with this id in the space.');
    return row;
  }

  private today(space: { timezone: string }): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(this.clock.now());
  }

  private async views(rows: Asset[]): Promise<AssetView[]> {
    if (rows.length === 0) return [];
    const valuations: AssetValuation[] = await this.db
      .select()
      .from(assetValuations)
      .where(
        inArray(
          assetValuations.assetId,
          rows.map((r) => r.id),
        ),
      )
      .orderBy(desc(assetValuations.valuedOn), desc(assetValuations.seq));
    const evidence =
      valuations.length === 0
        ? []
        : await this.db
            .select({ valuationId: valuationEvidence.valuationId, documentId: documents.id, filename: documents.filename, contentType: documents.contentType })
            .from(valuationEvidence)
            .innerJoin(documents, eq(documents.id, valuationEvidence.documentId))
            .where(
              inArray(
                valuationEvidence.valuationId,
                valuations.map((v) => v.id),
              ),
            )
            .orderBy(asc(valuationEvidence.attachedAt));
    return rows.map((a) => {
      const list: ValuationView[] = valuations
        .filter((v) => v.assetId === a.id)
        .map((v) => ({
          id: v.id,
          valuedOn: v.valuedOn,
          amountMinor: v.amountMinor.toString(),
          basis: v.basis,
          note: v.note,
          evidence: evidence.filter((e) => e.valuationId === v.id).map(({ documentId, filename, contentType }) => ({ documentId, filename, contentType })),
          createdAt: v.createdAt.toISOString(),
        }));
      const current = list[0] ?? null;
      return {
        id: a.id,
        description: a.description,
        category: a.category,
        acquiredOn: a.acquiredOn,
        costMinor: a.costMinor === null ? null : a.costMinor.toString(),
        note: a.note,
        disposedOn: a.disposedOn,
        disposalNote: a.disposalNote,
        standing: standingOf(current),
        current,
        valuations: list,
        createdAt: a.createdAt.toISOString(),
      };
    });
  }
}
