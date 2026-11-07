import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { memberships, ONBOARDING_STEPS, OnboardingPath, OnboardingProgress, onboardingProgress, OnboardingStep, spaces, User } from '../db/schema';
import { SpacesService } from '../spaces/spaces.service';

export interface OnboardingView {
  status: 'not_started' | 'in_progress' | 'completed' | 'dismissed';
  path: OnboardingPath | null;
  spaceId: string | null;
  step: OnboardingStep | null;
  /** 1-based, counting the choice of path as step one — so "step four" means the same to everyone. */
  stepNumber: number;
  steps: ('path' | OnboardingStep)[];
  /** True while the person has nothing recorded anywhere: the moment onboarding is for. */
  fresh: boolean;
}

const STEPS: ('path' | OnboardingStep)[] = ['path', ...ONBOARDING_STEPS];

/**
 * US-059 / FR-119, FR-120, AC-11.1, AC-11.2: a guided first run, by path — personal, household or
 * business — that ends at a working available-money figure. Each step's records are made through
 * the product's own endpoints; this keeps only where the person is, so they can leave and resume.
 */
@Injectable()
export class OnboardingService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
  ) {}

  async status(user: User): Promise<OnboardingView> {
    const [row] = await this.db.select().from(onboardingProgress).where(eq(onboardingProgress.userId, user.id));
    return this.view(user, row ?? null);
  }

  /** Step one: the path. A personal path uses the space everyone already has; a household or business is made here. */
  async start(user: User, input: { path: OnboardingPath; spaceName?: string }): Promise<OnboardingView> {
    const [existing] = await this.db.select().from(onboardingProgress).where(eq(onboardingProgress.userId, user.id));
    if (existing && !existing.completedAt && !existing.dismissedAt) {
      throw new AppError(HttpStatus.CONFLICT, 'onboarding_in_progress', 'Onboarding is already under way; continue it or leave it first.', { step: existing.step });
    }
    const now = this.clock.now();
    let spaceId: string;
    if (input.path === 'personal') {
      const [own] = await this.db
        .select({ id: spaces.id })
        .from(spaces)
        .innerJoin(memberships, and(eq(memberships.spaceId, spaces.id), eq(memberships.userId, user.id)))
        .where(and(eq(spaces.kind, 'personal'), eq(spaces.ownerUserId, user.id)));
      if (!own) throw new AppError(HttpStatus.CONFLICT, 'personal_space_missing', 'There is no personal space for this account.');
      spaceId = own.id;
    } else {
      const name = input.spaceName?.trim();
      if (!name) throw new AppError(HttpStatus.BAD_REQUEST, 'space_name_required', 'A household or business needs a name.');
      spaceId = (await this.spaces.createSharedSpace(user.id, { kind: input.path, name }, now)).id;
    }
    const values = { userId: user.id, path: input.path, spaceId, step: 'money' as const, startedAt: now, updatedAt: now, completedAt: null, dismissedAt: null };
    const [row] = await this.db
      .insert(onboardingProgress)
      .values(values)
      .onConflictDoUpdate({ target: onboardingProgress.userId, set: values })
      .returning();
    return this.view(user, row!);
  }

  /** FR-120: moving on, or back. A step can be revisited, never skipped ahead of — except the optional income step. */
  async goTo(user: User, step: OnboardingStep): Promise<OnboardingView> {
    const [row] = await this.db.select().from(onboardingProgress).where(eq(onboardingProgress.userId, user.id));
    if (!row || row.completedAt || row.dismissedAt) throw new AppError(HttpStatus.CONFLICT, 'onboarding_not_in_progress', 'There is no onboarding under way.');
    const from = ONBOARDING_STEPS.indexOf(row.step);
    const to = ONBOARDING_STEPS.indexOf(step);
    if (to > from + 1) throw new AppError(HttpStatus.CONFLICT, 'onboarding_step_ahead', 'Finish the current step first.', { step: row.step });
    const now = this.clock.now();
    const [saved] = await this.db
      .update(onboardingProgress)
      .set({ step, updatedAt: now, ...(step === 'done' ? { completedAt: now } : {}) })
      .where(eq(onboardingProgress.userId, user.id))
      .returning();
    return this.view(user, saved!);
  }

  /** Leaving onboarding by choice; it is not offered again, and can be started afresh later. */
  async dismiss(user: User): Promise<OnboardingView> {
    const now = this.clock.now();
    const [row] = await this.db.select().from(onboardingProgress).where(eq(onboardingProgress.userId, user.id));
    if (!row) {
      const personal = await this.db.select({ id: spaces.id }).from(spaces).where(and(eq(spaces.kind, 'personal'), eq(spaces.ownerUserId, user.id)));
      const [saved] = await this.db
        .insert(onboardingProgress)
        .values({ userId: user.id, path: 'personal', spaceId: personal[0]!.id, step: 'money', startedAt: now, updatedAt: now, dismissedAt: now })
        .returning();
      return this.view(user, saved!);
    }
    const [saved] = await this.db.update(onboardingProgress).set({ dismissedAt: now, updatedAt: now }).where(eq(onboardingProgress.userId, user.id)).returning();
    return this.view(user, saved!);
  }

  private async view(user: User, row: OnboardingProgress | null): Promise<OnboardingView> {
    const [entries] = await this.db.execute(sql`
      select exists (select 1 from journal_entries e join memberships m on m.space_id = e.space_id where m.user_id = ${user.id}) as any
    `).then((r) => r.rows as { any: boolean }[]);
    const fresh = !entries?.any;
    if (!row) return { status: 'not_started', path: null, spaceId: null, step: null, stepNumber: 1, steps: STEPS, fresh };
    const status = row.dismissedAt ? 'dismissed' : row.completedAt ? 'completed' : 'in_progress';
    return { status, path: row.path, spaceId: row.spaceId, step: row.step, stepNumber: STEPS.indexOf(row.step) + 1, steps: STEPS, fresh };
  }
}
