import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { type ClaimStatus, type ClaimStatusSource, type CoverageSource, type PolicyKind, type PolicyState, type PremiumCadence, RENEWAL_DAYS_AHEAD } from '@ufe/shared';
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { insuranceClaims, insuranceClaimStatuses, insurancePolicies, insurancePolicyTerms } from '../db/schema';
import { addDays } from '../income/schedule';
import { SpacesService } from '../spaces/spaces.service';

const TZ = 'America/Santo_Domingo';
/** A lapse is raised for a week after it happens. */
const LAPSE_WINDOW_DAYS = 7;

export interface ClaimStatusView {
  status: ClaimStatus;
  source: ClaimStatusSource;
  reportedOn: string;
  note: string | null;
}

export interface ClaimView {
  id: string;
  claimNumber: string | null;
  incidentOn: string;
  description: string;
  /**
   * FR-259, AC-25.4: the statuses in two lanes — what the insurer reported and what the person reported —
   * each with its latest. There is deliberately no single "status": the two are never blended.
   */
  byInsurer: { latest: ClaimStatusView | null; history: ClaimStatusView[] };
  byUser: { latest: ClaimStatusView | null; history: ClaimStatusView[] };
}

export interface PolicyView {
  id: string;
  insurer: string;
  policyNumber: string | null;
  kind: PolicyKind;
  insured: string;
  coverage: string | null;
  /** FR-258: who provided the coverage text — the person, or a verifying partner. */
  coverageSource: CoverageSource;
  currency: string;
  sumInsuredMinor: string | null;
  premiumMinor: string | null;
  premiumCadence: PremiumCadence | null;
  state: PolicyState;
  currentTerm: { startsOn: string; endsOn: string } | null;
  /** Days until the current term ends; negative once past. */
  daysToEnd: number | null;
  endedOn: string | null;
  terms: { startsOn: string; endsOn: string }[];
  claims: ClaimView[];
}

export interface PolicyInput {
  insurer: string;
  policyNumber: string | null;
  kind: PolicyKind;
  insured: string;
  coverage: string | null;
  currency: string;
  sumInsuredMinor: string | null;
  premiumMinor: string | null;
  premiumCadence: PremiumCadence | null;
  startsOn: string;
  endsOn: string;
}

const dayDiff = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/**
 * E25 / US-114 / FR-258–FR-260: policies and their renewals, so cover does not lapse unnoticed, and
 * claims with each status attributed to whoever reported it. A record, never an opinion: no payout is
 * estimated and no exclusion is interpreted.
 */
@Injectable()
export class InsuranceService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
  ) {}

  async list(userId: string, spaceId: string): Promise<PolicyView[]> {
    await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const rows = await this.db.select().from(insurancePolicies).where(eq(insurancePolicies.spaceId, spaceId)).orderBy(asc(insurancePolicies.createdAt));
    return this.views(rows);
  }

  async create(userId: string, spaceId: string, input: PolicyInput): Promise<PolicyView> {
    await this.spaces.requirePermission(userId, spaceId, 'ledger.post');
    if (input.endsOn <= input.startsOn) throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'term_order', 'A term ends after it starts.');
    const now = this.clock.now();
    const id = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(insurancePolicies)
        .values({
          spaceId,
          insurer: input.insurer.trim(),
          policyNumber: input.policyNumber?.trim() || null,
          kind: input.kind,
          insured: input.insured.trim(),
          coverage: input.coverage?.trim() || null,
          currency: input.currency,
          sumInsuredMinor: input.sumInsuredMinor === null ? null : BigInt(input.sumInsuredMinor),
          premiumMinor: input.premiumMinor === null ? null : BigInt(input.premiumMinor),
          premiumCadence: input.premiumCadence,
          createdBy: userId,
          createdAt: now,
        })
        .returning({ id: insurancePolicies.id });
      await tx.insert(insurancePolicyTerms).values({ spaceId, policyId: row!.id, startsOn: input.startsOn, endsOn: input.endsOn, recordedBy: userId, recordedAt: now });
      return row!.id;
    });
    return this.one(spaceId, id);
  }

  /** A renewal is a new term — by default starting where the last one ended. */
  async renew(userId: string, spaceId: string, policyId: string, input: { startsOn: string | null; endsOn: string }): Promise<PolicyView> {
    await this.spaces.requirePermission(userId, spaceId, 'ledger.post');
    const p = await this.find(spaceId, policyId);
    if (p.endedOn) throw new AppError(HttpStatus.CONFLICT, 'policy_ended', 'This policy was ended; record a new one instead.');
    const [last] = await this.db.select().from(insurancePolicyTerms).where(eq(insurancePolicyTerms.policyId, p.id)).orderBy(desc(insurancePolicyTerms.startsOn)).limit(1);
    const startsOn = input.startsOn ?? last!.endsOn;
    if (startsOn <= last!.startsOn) throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'term_order', 'A renewal starts after the term it follows.');
    if (input.endsOn <= startsOn) throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'term_order', 'A term ends after it starts.');
    await this.db.insert(insurancePolicyTerms).values({ spaceId, policyId: p.id, startsOn, endsOn: input.endsOn, recordedBy: userId, recordedAt: this.clock.now() });
    return this.one(spaceId, p.id);
  }

  /** Ended on purpose: no renewal is raised for it again. */
  async end(userId: string, spaceId: string, policyId: string, endedOn: string): Promise<PolicyView> {
    await this.spaces.requirePermission(userId, spaceId, 'ledger.post');
    const p = await this.find(spaceId, policyId);
    if (endedOn > this.today()) throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'date_future', 'That date is after today.');
    await this.db.update(insurancePolicies).set({ endedOn }).where(eq(insurancePolicies.id, p.id));
    return this.one(spaceId, p.id);
  }

  async claim(userId: string, spaceId: string, policyId: string, input: { claimNumber: string | null; incidentOn: string; description: string; status: ClaimStatus; reportedOn: string; note: string | null }): Promise<PolicyView> {
    await this.spaces.requirePermission(userId, spaceId, 'ledger.post');
    const p = await this.find(spaceId, policyId);
    const today = this.today();
    if (input.incidentOn > today || input.reportedOn > today) throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'date_future', 'That date is after today.');
    if (input.reportedOn < input.incidentOn) throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'before_incident', 'A status is reported on or after the incident.');
    const now = this.clock.now();
    await this.db.transaction(async (tx) => {
      const [c] = await tx
        .insert(insuranceClaims)
        .values({ spaceId, policyId: p.id, claimNumber: input.claimNumber?.trim() || null, incidentOn: input.incidentOn, description: input.description.trim(), createdBy: userId, createdAt: now })
        .returning({ id: insuranceClaims.id });
      await tx.insert(insuranceClaimStatuses).values({ spaceId, claimId: c!.id, status: input.status, source: 'user', reportedOn: input.reportedOn, note: input.note?.trim() || null, recordedBy: userId, recordedAt: now });
    });
    return this.one(spaceId, p.id);
  }

  /** FR-259: the person reports a status as theirs. An insurer's report arrives only from an insurer. */
  async report(userId: string, spaceId: string, claimId: string, input: { status: ClaimStatus; reportedOn: string; note: string | null }): Promise<PolicyView> {
    await this.spaces.requirePermission(userId, spaceId, 'ledger.post');
    const [c] = await this.db.select().from(insuranceClaims).where(and(eq(insuranceClaims.id, claimId), eq(insuranceClaims.spaceId, spaceId)));
    if (!c) throw new AppError(HttpStatus.NOT_FOUND, 'claim_not_found', 'No such claim.');
    if (input.reportedOn > this.today()) throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'date_future', 'That date is after today.');
    if (input.reportedOn < c.incidentOn) throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'before_incident', 'A status is reported on or after the incident.');
    await this.db.insert(insuranceClaimStatuses).values({ spaceId, claimId: c.id, status: input.status, source: 'user', reportedOn: input.reportedOn, note: input.note?.trim() || null, recordedBy: userId, recordedAt: this.clock.now() });
    return this.one(spaceId, c.policyId);
  }

  /** For the daily run: policies of a space whose term ends within a month, or lapsed within the week. */
  async renewalsDue(spaceId: string, today: string): Promise<{ id: string; label: string; endsOn: string; when: 'soon' | 'today' | 'late' }[]> {
    const policies = await this.db.select().from(insurancePolicies).where(and(eq(insurancePolicies.spaceId, spaceId), isNull(insurancePolicies.endedOn)));
    if (policies.length === 0) return [];
    const terms = await this.db.select().from(insurancePolicyTerms).where(inArray(insurancePolicyTerms.policyId, policies.map((p) => p.id)));
    const out: { id: string; label: string; endsOn: string; when: 'soon' | 'today' | 'late' }[] = [];
    for (const p of policies) {
      const endsOn = terms.filter((t) => t.policyId === p.id).reduce((m, t) => (t.endsOn > m ? t.endsOn : m), '');
      if (!endsOn || endsOn > addDays(today, RENEWAL_DAYS_AHEAD) || endsOn < addDays(today, -LAPSE_WINDOW_DAYS)) continue;
      out.push({ id: p.id, label: `${p.insurer} · ${p.insured}`, endsOn, when: endsOn < today ? 'late' : endsOn === today ? 'today' : 'soon' });
    }
    return out;
  }

  // ---------------------------------------------------------------------------------------------

  private async one(spaceId: string, id: string): Promise<PolicyView> {
    return (await this.views(await this.db.select().from(insurancePolicies).where(and(eq(insurancePolicies.id, id), eq(insurancePolicies.spaceId, spaceId)))))[0]!;
  }

  private async views(rows: (typeof insurancePolicies.$inferSelect)[]): Promise<PolicyView[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const terms = await this.db.select().from(insurancePolicyTerms).where(inArray(insurancePolicyTerms.policyId, ids)).orderBy(asc(insurancePolicyTerms.startsOn));
    const claims = await this.db.select().from(insuranceClaims).where(inArray(insuranceClaims.policyId, ids)).orderBy(desc(insuranceClaims.incidentOn), desc(insuranceClaims.createdAt));
    const statuses = claims.length
      ? await this.db
          .select()
          .from(insuranceClaimStatuses)
          .where(inArray(insuranceClaimStatuses.claimId, claims.map((c) => c.id)))
          .orderBy(asc(insuranceClaimStatuses.reportedOn), asc(insuranceClaimStatuses.recordedAt))
      : [];
    const today = this.today();
    const lane = (claimId: string, source: ClaimStatusSource) => {
      const history = statuses.filter((s) => s.claimId === claimId && s.source === source).map((s) => ({ status: s.status, source: s.source, reportedOn: s.reportedOn, note: s.note }));
      return { latest: history.at(-1) ?? null, history };
    };
    return rows.map((p) => {
      const mine = terms.filter((t) => t.policyId === p.id).map((t) => ({ startsOn: t.startsOn, endsOn: t.endsOn }));
      const current = mine.at(-1) ?? null;
      const daysToEnd = current ? dayDiff(today, current.endsOn) : null;
      const state: PolicyState = p.endedOn ? 'ended' : daysToEnd === null || daysToEnd < 0 ? 'lapsed' : daysToEnd <= RENEWAL_DAYS_AHEAD ? 'renewing_soon' : 'active';
      return {
        id: p.id,
        insurer: p.insurer,
        policyNumber: p.policyNumber,
        kind: p.kind,
        insured: p.insured,
        coverage: p.coverage,
        coverageSource: p.coverageSource,
        currency: p.currency,
        sumInsuredMinor: p.sumInsuredMinor?.toString() ?? null,
        premiumMinor: p.premiumMinor?.toString() ?? null,
        premiumCadence: p.premiumCadence,
        state,
        currentTerm: current,
        daysToEnd,
        endedOn: p.endedOn,
        terms: mine,
        claims: claims
          .filter((c) => c.policyId === p.id)
          .map((c) => ({ id: c.id, claimNumber: c.claimNumber, incidentOn: c.incidentOn, description: c.description, byInsurer: lane(c.id, 'insurer'), byUser: lane(c.id, 'user') })),
      };
    });
  }

  private async find(spaceId: string, id: string) {
    const [p] = await this.db.select().from(insurancePolicies).where(and(eq(insurancePolicies.id, id), eq(insurancePolicies.spaceId, spaceId)));
    if (!p) throw new AppError(HttpStatus.NOT_FOUND, 'policy_not_found', 'No such policy.');
    return p;
  }

  private today(): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(this.clock.now());
  }
}
