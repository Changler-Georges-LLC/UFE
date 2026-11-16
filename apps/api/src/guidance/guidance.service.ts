import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, sql } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { type GuidanceAudience, guidanceArticles, type GuidanceCategory } from '../db/schema';

const TZ = 'America/Santo_Domingo';

export interface GuidanceInput {
  slug: string;
  category: GuidanceCategory;
  audiences: GuidanceAudience[];
  title: string;
  summary: string;
  institution: { name: string; url: string | null };
  documents: string[];
  steps: string[];
  limitations: string;
  sources: { title: string; url: string }[];
}

export interface GuidanceView extends GuidanceInput {
  id: string;
  version: number;
  status: 'draft' | 'published' | 'withdrawn';
  reviewer: { name: string; role: string | null } | null;
  verifiedOn: string | null;
  reviewDue: string | null;
  publishedAt: string | null;
  /** AC-15.2: past its review date — shown degraded, and nothing may calculate from it. */
  stale: boolean;
}

type Row = typeof guidanceArticles.$inferSelect;

/**
 * US-081 / FR-165–FR-167, AC-15.1, AC-15.2: Dominican processes in plain language, each with its
 * institution, documents, steps, audience, sources and limits. Only published guidance reaches anyone;
 * publishing needs a source and a named reviewer; past its review date it is stale, shown so, and
 * refused to any calculation that would lean on it.
 */
@Injectable()
export class GuidanceService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
  ) {}

  /** What a person may read: the latest published version of each item, for an audience if asked. */
  async list(audience?: GuidanceAudience): Promise<GuidanceView[]> {
    const rows = await this.db.select().from(guidanceArticles).where(eq(guidanceArticles.status, 'published')).orderBy(guidanceArticles.category, guidanceArticles.title);
    return rows.filter((r) => !audience || r.audiences.includes(audience)).map((r) => this.view(r));
  }

  async read(slug: string): Promise<GuidanceView> {
    const [row] = await this.db
      .select()
      .from(guidanceArticles)
      .where(and(eq(guidanceArticles.slug, slug), eq(guidanceArticles.status, 'published')))
      .orderBy(desc(guidanceArticles.version))
      .limit(1);
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'guidance_not_found', 'No published guidance with that name.');
    return this.view(row);
  }

  /** AC-15.2: what any calculation that rests on guidance must call first. Stale guidance blocks it. */
  async requireCurrent(slug: string): Promise<GuidanceView> {
    const g = await this.read(slug);
    if (g.stale) throw new AppError(HttpStatus.CONFLICT, 'guidance_stale', 'The guidance this relies on is past its review date; it cannot be used until it is reviewed.', { slug, reviewDue: g.reviewDue });
    return g;
  }

  // ---- The editors' side, behind the internal token ------------------------------------------------

  async all(): Promise<GuidanceView[]> {
    return (await this.db.select().from(guidanceArticles).orderBy(guidanceArticles.slug, desc(guidanceArticles.version))).map((r) => this.view(r));
  }

  /** A new draft: a new item, or the next version of one — a published version is never edited. */
  async draft(input: GuidanceInput): Promise<GuidanceView> {
    const next = Number(((await this.db.execute(sql`select coalesce(max(version), 0) + 1 as n from guidance_articles where slug = ${input.slug}`)).rows[0] as { n: number | string }).n);
    const [row] = await this.db.insert(guidanceArticles).values({ ...input, version: next, status: 'draft', createdAt: this.clock.now() }).returning();
    return this.view(row!);
  }

  async edit(id: string, input: GuidanceInput): Promise<GuidanceView> {
    const current = await this.byId(id);
    if (current.status !== 'draft') throw new AppError(HttpStatus.CONFLICT, 'guidance_not_draft', 'Only a draft can be edited; publish a new version instead.');
    const [row] = await this.db.update(guidanceArticles).set({ ...input, slug: current.slug }).where(eq(guidanceArticles.id, id)).returning();
    return this.view(row!);
  }

  /** FR-167 / AC-15.1: no source, or no named reviewer, and it is not published. */
  async publish(id: string, review: { reviewerName: string; reviewerRole?: string; verifiedOn: string; reviewDue: string }): Promise<GuidanceView> {
    const current = await this.byId(id);
    if (current.status !== 'draft') throw new AppError(HttpStatus.CONFLICT, 'guidance_not_draft', 'Only a draft can be published.');
    if (current.sources.length === 0 || current.sources.some((s) => !s.url.trim())) throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'source_required', 'Guidance is published only with its source.');
    if (!review.reviewerName.trim()) throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'reviewer_required', 'Guidance is published only with a named reviewer.');
    if (review.reviewDue <= review.verifiedOn) throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'validation_failed', 'The review date comes after the verification date.');
    // The version it replaces is withdrawn: one published version of each item at a time.
    await this.db.update(guidanceArticles).set({ status: 'withdrawn' }).where(and(eq(guidanceArticles.slug, current.slug), eq(guidanceArticles.status, 'published')));
    const [row] = await this.db
      .update(guidanceArticles)
      .set({ status: 'published', reviewerName: review.reviewerName.trim(), reviewerRole: review.reviewerRole?.trim() || null, verifiedOn: review.verifiedOn, reviewDue: review.reviewDue, publishedAt: this.clock.now() })
      .where(eq(guidanceArticles.id, id))
      .returning();
    return this.view(row!);
  }

  async withdraw(id: string): Promise<GuidanceView> {
    const current = await this.byId(id);
    if (current.status !== 'published') throw new AppError(HttpStatus.CONFLICT, 'guidance_not_published', 'Only published guidance can be withdrawn.');
    const [row] = await this.db.update(guidanceArticles).set({ status: 'withdrawn' }).where(eq(guidanceArticles.id, id)).returning();
    return this.view(row!);
  }

  private async byId(id: string): Promise<Row> {
    const [row] = await this.db.select().from(guidanceArticles).where(eq(guidanceArticles.id, id));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'guidance_not_found', 'No such guidance.');
    return row;
  }

  private view(r: Row): GuidanceView {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(this.clock.now());
    return {
      id: r.id,
      slug: r.slug,
      version: r.version,
      category: r.category,
      audiences: r.audiences,
      title: r.title,
      summary: r.summary,
      institution: r.institution,
      documents: r.documents,
      steps: r.steps,
      limitations: r.limitations,
      sources: r.sources,
      status: r.status,
      reviewer: r.reviewerName ? { name: r.reviewerName, role: r.reviewerRole } : null,
      verifiedOn: r.verifiedOn,
      reviewDue: r.reviewDue,
      publishedAt: r.publishedAt?.toISOString() ?? null,
      stale: r.status === 'published' && r.reviewDue !== null && today > r.reviewDue,
    };
  }
}
