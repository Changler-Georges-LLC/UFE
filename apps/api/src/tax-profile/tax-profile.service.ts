import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { determineTaxCategory, type RuleStanding, TAX_ANSWER_OPTIONS, type TaxAnswers, type TaxCategory, type TaxQuestion, TAX_QUESTIONS } from '@ufe/shared';
import { and, asc, desc, eq } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { taxDeterminations, taxDeterminationSteps, taxProfiles, type User } from '../db/schema';
import { isUniqueViolation } from '../ledger/ledger.service';
import { RulesService, type RuleSetView } from '../rules/rules.service';
import { SpacesService } from '../spaces/spaces.service';

type DeterminationRow = typeof taxDeterminations.$inferSelect;
type ProfileRow = typeof taxProfiles.$inferSelect;

export interface TaxStepView {
  question: TaxQuestion;
  answer: string;
  /** The rule row the answer was matched to, what it holds and its sources; null if unresolved. */
  rule: { row: string; value: unknown; sources: { fact: string; authority: string; documentRef: string; url: string | null; confidence: string }[] } | null;
}

/** FR-175: a determination with every answer and the rule row and version behind it. */
export interface TaxDeterminationView {
  id: string;
  ruleSet: { id: string; version: number; title: string; standing: RuleStanding; signed: boolean };
  outcome: 'determined' | 'indeterminate';
  category: TaxCategory | null;
  itbisRegistered: boolean | null;
  /** FR-176: the question it stopped on — answered "unsure", or a case the rule set does not hold. */
  unresolved: { question: TaxQuestion; reason: 'unsure' | 'not_covered' } | null;
  steps: TaxStepView[];
  /** US-087: the determination this one revises, the question changed and the answer it replaced. */
  revises: { id: string; question: TaxQuestion; previousAnswer: string } | null;
  /** Later determinations that revise this one, oldest first; this one stays as it was. */
  revisedBy: { id: string; question: TaxQuestion; createdAt: string }[];
  createdAt: string;
}

export interface TaxProfileView {
  id: string;
  determinationId: string;
  taxId: string;
  category: TaxCategory;
  itbisRegistered: boolean;
  activity: string | null;
  effectiveFrom: string;
  /** FR-174: whether each field was stated or confirmed by the taxpayer — never inferred. */
  fieldSources: Record<string, 'stated' | 'confirmed'>;
  confirmedAt: string;
}

/**
 * Whether a tax calculation may run today: `ready` with a confirmed profile in force; otherwise refused —
 * `unconfirmed` (AC-16.4) or `indeterminate` with the question it stopped on (AC-16.1).
 */
export type TaxReadiness =
  | { status: 'ready'; profileId: string }
  | { status: 'unconfirmed' }
  | { status: 'indeterminate'; question: TaxQuestion; reason: 'unsure' | 'not_covered' };

/** FR-176: where to settle what UFE cannot determine. */
export const OFFICIAL_CHANNEL = 'dgii';

export interface TaxProfileSummary {
  /** Whether a calculation that depends on the profile may run today, and if not, why. */
  readiness: TaxReadiness;
  /** The profile in force today; null before one is confirmed or takes effect. */
  current: TaxProfileView | null;
  /** FR-177: every profile, newest date first; none is ever retyped. */
  history: TaxProfileView[];
  /** The latest questionnaire answered, confirmed or not. */
  latest: TaxDeterminationView | null;
}

export interface ConfirmInput {
  determinationId: string;
  taxId: string;
  activity?: string;
  effectiveFrom: string;
}

/**
 * E16 / US-085: a business's tax category, from a short questionnaire about what the DGII registered —
 * never from what the business does (FR-174). Each answer is matched to a row of the tax applicability
 * rule set and kept with it (FR-175); the category becomes the profile only once the taxpayer confirms it,
 * from a date (FR-173, FR-177).
 */
@Injectable()
export class TaxProfileService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly rules: RulesService,
  ) {}

  async summary(userId: string, spaceId: string): Promise<TaxProfileSummary> {
    const space = await this.business(userId, spaceId, 'ledger.read');
    const today = this.today(space.timezone);
    const profiles = await this.db.select().from(taxProfiles).where(eq(taxProfiles.spaceId, spaceId)).orderBy(desc(taxProfiles.effectiveFrom));
    const [latest] = await this.db.select().from(taxDeterminations).where(eq(taxDeterminations.spaceId, spaceId)).orderBy(desc(taxDeterminations.createdAt)).limit(1);
    const history = profiles.map(profileView);
    const current = history.find((p) => p.effectiveFrom <= today) ?? null;
    return { readiness: this.readiness(current, latest), current, history, latest: latest ? await this.view(latest) : null };
  }

  /**
   * E16 / US-086: the profile a calculation dated `day` must use (FR-178). Without a confirmed profile in
   * force that day it is refused: an indeterminate questionnaire names its question and the official
   * channel (FR-176, AC-16.1); otherwise the taxpayer is asked to confirm a profile (AC-16.4).
   */
  async forCalculation(spaceId: string, day: string): Promise<ProfileRow> {
    const profiles = await this.db.select().from(taxProfiles).where(eq(taxProfiles.spaceId, spaceId)).orderBy(desc(taxProfiles.effectiveFrom));
    const profile = profiles.find((p) => p.effectiveFrom <= day);
    if (profile) return profile;
    const [latest] = await this.db.select().from(taxDeterminations).where(eq(taxDeterminations.spaceId, spaceId)).orderBy(desc(taxDeterminations.createdAt)).limit(1);
    const readiness = this.readiness(null, latest);
    if (readiness.status === 'indeterminate') {
      throw new AppError(HttpStatus.CONFLICT, 'tax_indeterminate', 'Your tax category could not be determined, so this cannot be calculated.', {
        question: readiness.question,
        reason: readiness.reason,
        channel: OFFICIAL_CHANNEL,
      });
    }
    throw new AppError(HttpStatus.CONFLICT, 'tax_profile_unconfirmed', 'Confirm your tax profile before anything is calculated with it.', {
      day,
      ...(profiles.length > 0 ? { startsOn: profiles[profiles.length - 1]!.effectiveFrom } : {}),
    });
  }

  private readiness(current: TaxProfileView | null, latest: DeterminationRow | undefined): TaxReadiness {
    if (current) return { status: 'ready', profileId: current.id };
    if (latest?.outcome === 'indeterminate' && latest.unresolvedQuestion && latest.unresolvedReason) {
      return { status: 'indeterminate', question: latest.unresolvedQuestion, reason: latest.unresolvedReason };
    }
    return { status: 'unconfirmed' };
  }

  async determination(userId: string, spaceId: string, id: string): Promise<TaxDeterminationView> {
    await this.business(userId, spaceId, 'ledger.read');
    return this.view(await this.row(spaceId, id));
  }

  /** Answers the questionnaire against the rule set in force today; the result is kept, whatever it is. */
  async determine(actor: User, spaceId: string, idempotencyKey: string, answers: TaxAnswers): Promise<TaxDeterminationView> {
    const space = await this.business(actor.id, spaceId, 'ledger.post');
    return this.create(actor, spaceId, space.timezone, idempotencyKey, answers, null);
  }

  /**
   * US-087 / AC-16.2: disagree with one step. The answer to one question is changed and the rest kept;
   * the result is a new determination linked to the one it revises, which is never edited.
   */
  async revise(actor: User, spaceId: string, id: string, idempotencyKey: string, change: { question: TaxQuestion; answer: string }): Promise<TaxDeterminationView> {
    const space = await this.business(actor.id, spaceId, 'ledger.post');
    const replay = await this.byKey(spaceId, idempotencyKey);
    if (replay) return this.view(replay);
    const original = await this.row(spaceId, id);
    if (!(TAX_ANSWER_OPTIONS[change.question] as readonly string[]).includes(change.answer)) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'validation_failed', 'That is not an answer to this question.', { question: change.question });
    }
    const steps = await this.db.select().from(taxDeterminationSteps).where(eq(taxDeterminationSteps.determinationId, original.id));
    const answers = Object.fromEntries(steps.map((x) => [x.question, x.answer])) as unknown as TaxAnswers;
    if (answers[change.question] === change.answer) {
      throw new AppError(HttpStatus.CONFLICT, 'tax_answer_unchanged', 'That is already the answer to this question.', { question: change.question });
    }
    return this.create(actor, spaceId, space.timezone, idempotencyKey, { ...answers, [change.question]: change.answer } as TaxAnswers, { id: original.id, question: change.question });
  }

  private async create(actor: User, spaceId: string, timezone: string, idempotencyKey: string, answers: TaxAnswers, revision: { id: string; question: TaxQuestion } | null): Promise<TaxDeterminationView> {
    const replay = await this.byKey(spaceId, idempotencyKey);
    if (replay) return this.view(replay);
    const set = await this.rules.forCalculation('tax_applicability', this.today(timezone));
    const result = determineTaxCategory(answers, set.values);
    try {
      const id = await this.db.transaction(async (tx) => {
        const [row] = await tx
          .insert(taxDeterminations)
          .values({
            spaceId,
            ruleSetId: set.id,
            outcome: result.outcome,
            category: result.outcome === 'determined' ? result.category : null,
            itbisRegistered: result.outcome === 'determined' ? result.itbisRegistered : null,
            unresolvedQuestion: result.outcome === 'indeterminate' ? result.unresolved : null,
            unresolvedReason: result.outcome === 'indeterminate' ? result.reason : null,
            revisesId: revision?.id ?? null,
            revisedQuestion: revision?.question ?? null,
            idempotencyKey,
            actorUserId: actor.id,
            createdAt: this.clock.now(),
          })
          .returning({ id: taxDeterminations.id });
        await tx.insert(taxDeterminationSteps).values(result.steps.map((s, i) => ({ spaceId, determinationId: row!.id, position: i + 1, question: s.question, answer: s.answer, ruleRow: s.ruleRow })));
        return row!.id;
      });
      return this.view(await this.row(spaceId, id));
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      return this.view((await this.byKey(spaceId, idempotencyKey))!);
    }
  }

  /**
   * FR-173, FR-177: the taxpayer confirms a determined category as their profile from a date. Only forward:
   * a profile never starts on or before one already recorded, so earlier figures keep what was in force.
   */
  async confirm(actor: User, spaceId: string, input: ConfirmInput): Promise<TaxProfileView> {
    await this.business(actor.id, spaceId, 'ledger.post');
    const determination = await this.row(spaceId, input.determinationId);
    const [same] = await this.db.select().from(taxProfiles).where(and(eq(taxProfiles.spaceId, spaceId), eq(taxProfiles.determinationId, determination.id), eq(taxProfiles.effectiveFrom, input.effectiveFrom)));
    if (same) return profileView(same);
    if (determination.outcome !== 'determined') {
      throw new AppError(HttpStatus.CONFLICT, 'tax_indeterminate', 'This questionnaire could not determine a category, so there is nothing to confirm.', {
        question: determination.unresolvedQuestion,
        reason: determination.unresolvedReason,
      });
    }
    const [last] = await this.db.select().from(taxProfiles).where(eq(taxProfiles.spaceId, spaceId)).orderBy(desc(taxProfiles.effectiveFrom)).limit(1);
    if (last && input.effectiveFrom <= last.effectiveFrom) {
      throw new AppError(HttpStatus.CONFLICT, 'tax_profile_backdated', 'A change applies forward, after the profile already recorded.', { after: last.effectiveFrom });
    }
    try {
      const now = this.clock.now();
      const [row] = await this.db
        .insert(taxProfiles)
        .values({
          spaceId,
          determinationId: determination.id,
          taxId: input.taxId,
          category: determination.category!,
          itbisRegistered: determination.itbisRegistered!,
          activity: input.activity?.trim() || null,
          effectiveFrom: input.effectiveFrom,
          // The category and the ITBIS election are the taxpayer's answers, confirmed; the rest they typed.
          fieldSources: { taxId: 'stated', category: 'confirmed', itbisRegistered: 'confirmed', ...(input.activity?.trim() ? { activity: 'stated' } : {}), effectiveFrom: 'stated' },
          confirmedAt: now,
          actorUserId: actor.id,
          createdAt: now,
        })
        .returning();
      return profileView(row!);
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      throw new AppError(HttpStatus.CONFLICT, 'tax_profile_backdated', 'A profile already starts on that day.', { after: input.effectiveFrom });
    }
  }

  private async view(d: DeterminationRow): Promise<TaxDeterminationView> {
    const set: RuleSetView = await this.rules.forReplay(d.ruleSetId);
    const steps = await this.db.select().from(taxDeterminationSteps).where(eq(taxDeterminationSteps.determinationId, d.id)).orderBy(asc(taxDeterminationSteps.position));
    const [previous] = d.revisesId && d.revisedQuestion
      ? await this.db.select({ answer: taxDeterminationSteps.answer }).from(taxDeterminationSteps).where(and(eq(taxDeterminationSteps.determinationId, d.revisesId), eq(taxDeterminationSteps.question, d.revisedQuestion)))
      : [];
    const later = await this.db.select().from(taxDeterminations).where(and(eq(taxDeterminations.spaceId, d.spaceId), eq(taxDeterminations.revisesId, d.id))).orderBy(asc(taxDeterminations.createdAt));
    return {
      id: d.id,
      ruleSet: { id: set.id, version: set.version, title: set.title, standing: set.standing, signed: set.reviewer !== null },
      outcome: d.outcome,
      category: d.category,
      itbisRegistered: d.itbisRegistered,
      unresolved: d.unresolvedQuestion && d.unresolvedReason ? { question: d.unresolvedQuestion, reason: d.unresolvedReason } : null,
      steps: [...steps]
        .sort((a, b) => TAX_QUESTIONS.indexOf(a.question) - TAX_QUESTIONS.indexOf(b.question))
        .map((s) => ({
          question: s.question,
          answer: s.answer,
          rule: s.ruleRow
            ? {
                row: s.ruleRow,
                value: set.values[s.ruleRow] ?? null,
                sources: set.sources.filter((x) => x.factKey === s.ruleRow).map((x) => ({ fact: x.fact, authority: x.authority, documentRef: x.documentRef, url: x.url ?? null, confidence: x.confidence })),
              }
            : null,
        })),
      revises: d.revisesId && d.revisedQuestion && previous ? { id: d.revisesId, question: d.revisedQuestion, previousAnswer: previous.answer } : null,
      revisedBy: later.map((r) => ({ id: r.id, question: r.revisedQuestion!, createdAt: r.createdAt.toISOString() })),
      createdAt: d.createdAt.toISOString(),
    };
  }

  private async row(spaceId: string, id: string): Promise<DeterminationRow> {
    const [row] = await this.db.select().from(taxDeterminations).where(and(eq(taxDeterminations.spaceId, spaceId), eq(taxDeterminations.id, id)));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'tax_determination_not_found', 'No such determination.');
    return row;
  }

  private async byKey(spaceId: string, key: string): Promise<DeterminationRow | undefined> {
    const [row] = await this.db.select().from(taxDeterminations).where(and(eq(taxDeterminations.spaceId, spaceId), eq(taxDeterminations.idempotencyKey, key)));
    return row;
  }

  private today(timezone: string): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(this.clock.now());
  }

  private async business(userId: string, spaceId: string, action: 'ledger.post' | 'ledger.read') {
    const space = await this.spaces.requirePermission(userId, spaceId, action);
    if (space.kind !== 'business') throw new AppError(HttpStatus.BAD_REQUEST, 'business_only', 'A tax profile is for a business.');
    return space;
  }
}

function profileView(p: ProfileRow): TaxProfileView {
  return {
    id: p.id,
    determinationId: p.determinationId,
    taxId: p.taxId,
    category: p.category,
    itbisRegistered: p.itbisRegistered,
    activity: p.activity,
    effectiveFrom: p.effectiveFrom,
    fieldSources: p.fieldSources,
    confirmedAt: p.confirmedAt.toISOString(),
  };
}
