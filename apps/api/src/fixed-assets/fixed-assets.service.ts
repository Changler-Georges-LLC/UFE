import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { type DepreciationMethod, IMPAIRMENT_LABEL } from '@ufe/shared';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import {
  Account,
  accounts,
  assetImpairments,
  depreciationPolicies,
  depreciationPostings,
  FixedAsset,
  fixedAssets,
  journalEntries,
  journalLines,
  User,
} from '../db/schema';
import { dbRefusal, isControlAccount, isUniqueViolation } from '../ledger/ledger.service';
import { SpacesService } from '../spaces/spaces.service';
import { addMonths, lastDayOf, monthOf, monthsBetween, type PolicyVersion, schedule, ScheduleRow } from './schedule';

export interface AssetInput {
  name: string;
  location?: string;
  acquiredOn: string;
  costMinor: string;
  fundingAccountId: string;
  method: DepreciationMethod;
  usefulLifeMonths: number;
  residualMinor: string;
}

export interface PolicyChange {
  method?: DepreciationMethod;
  usefulLifeMonths?: number;
  residualMinor?: string;
  reason: string;
}

export interface ImpairmentInput {
  impairedOn: string;
  amountMinor: string;
  basis: string;
}

export interface DisposalInput {
  disposedOn: string;
  proceedsMinor: string;
  proceedsAccountId?: string;
}

export interface PolicyView {
  version: number;
  effectiveFrom: string;
  method: DepreciationMethod;
  usefulLifeMonths: number;
  residualMinor: string;
  reason: string | null;
  createdAt: string;
}

export interface AssetSummary {
  id: string;
  name: string;
  location: string | null;
  acquiredOn: string;
  costMinor: string;
  policy: PolicyView;
  /** Depreciation posted so far. */
  accumulatedDepreciationMinor: string;
  impairedMinor: string;
  /** Cost less depreciation posted and impairments. */
  netBookValueMinor: string;
  /** The first month whose depreciation has not been posted; null when nothing is left to post. */
  nextPeriod: string | null;
  disposal: { disposedOn: string; proceedsMinor: string; gainLossMinor: string; entryId: string } | null;
}

export interface AssetDetail extends AssetSummary {
  fundingAccountId: string;
  acquisitionEntryId: string;
  policies: PolicyView[];
  /** FR-271, AC-27.1: every month, posted and to come, each naming the policy version it follows. */
  schedule: {
    policyVersion: number;
    rows: { period: string; policyVersion: number; amountMinor: string; accumulatedMinor: string; netBookValueMinor: string; posted: boolean; entryId: string | null }[];
    totals: { postedMinor: string; plannedMinor: string; scheduledMinor: string };
  };
  /** FR-274: each one the owner's judgement, labelled so, with the basis in their words. */
  impairments: { id: string; impairedOn: string; amountMinor: string; basis: string; label: typeof IMPAIRMENT_LABEL; entryId: string }[];
}

export interface RunResult {
  through: string;
  posted: { assetId: string; period: string; amountMinor: string; entryId: string }[];
  totalMinor: string;
  /** A month that could not be posted — its period closed — and every later month of that asset with it. */
  refused: { assetId: string; period: string; code: string }[];
}

const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const sum = (xs: bigint[]) => xs.reduce((a, b) => a + b, 0n);
const minor = (s: string) => BigInt(s);

const policyView = (p: typeof depreciationPolicies.$inferSelect): PolicyView => ({
  version: p.version,
  effectiveFrom: p.effectiveFrom,
  method: p.method,
  usefulLifeMonths: p.usefulLifeMonths,
  residualMinor: p.residualMinor.toString(),
  reason: p.reason,
  createdAt: p.createdAt.toISOString(),
});

/**
 * E27 / US-118 / FR-270–FR-274: a business's asset register, depreciated from a policy the owner states.
 * Every money effect is an entry; no entry is ever changed (AC-27.2), so a change of policy or an
 * impairment only reshapes the months not yet posted.
 */
@Injectable()
export class FixedAssetsService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
  ) {}

  async list(userId: string, spaceId: string): Promise<AssetSummary[]> {
    await this.business(userId, spaceId, 'ledger.read');
    const rows = await this.db.select().from(fixedAssets).where(eq(fixedAssets.spaceId, spaceId)).orderBy(asc(fixedAssets.acquiredOn), asc(fixedAssets.createdAt));
    const details = await this.load(rows);
    return details.map(({ summary }) => summary);
  }

  async detail(userId: string, spaceId: string, assetId: string): Promise<AssetDetail> {
    await this.business(userId, spaceId, 'ledger.read');
    return (await this.load([await this.find(spaceId, assetId)]))[0]!.detail;
  }

  /** FR-270: the asset enters the register and the books together — cost to fixed assets, from what paid for it. */
  async create(actor: User, spaceId: string, idempotencyKey: string, input: AssetInput): Promise<AssetDetail> {
    const space = await this.business(actor.id, spaceId, 'ledger.post');
    const requestHash = hash(['fixed-asset', input]);
    const [replay] = await this.db
      .select()
      .from(fixedAssets)
      .where(and(eq(fixedAssets.spaceId, spaceId), eq(fixedAssets.idempotencyKey, idempotencyKey)));
    if (replay) {
      if (replay.requestHash !== requestHash) throw new AppError(HttpStatus.CONFLICT, 'idempotency_key_reused', 'This idempotency key was already used for a different asset.');
      return this.detail(actor.id, spaceId, replay.id);
    }
    const cost = minor(input.costMinor);
    const residual = minor(input.residualMinor);
    if (cost <= 0n) throw new AppError(HttpStatus.BAD_REQUEST, 'cost_invalid', 'An asset costs more than nothing.');
    if (residual > cost) throw new AppError(HttpStatus.BAD_REQUEST, 'residual_above_cost', 'The residual value cannot be more than the cost.');
    if (input.acquiredOn > this.today(space.timezone)) throw new AppError(HttpStatus.BAD_REQUEST, 'date_in_future', 'An asset is acquired today or before.');
    const chart = await this.chart(spaceId);
    const funding = chart.find((a) => a.id === input.fundingAccountId);
    // Drawings take money out of the business; they never pay for something it keeps.
    if (!funding || funding.isGroup || funding.archivedAt || isControlAccount(funding) || funding.templateKey === 'owner_drawings' || !['asset', 'liability', 'equity'].includes(funding.type)) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'funding_account_invalid', 'Choose the money account, loan or capital that paid for it.', { accountId: input.fundingAccountId });
    }
    const fixed = this.account(chart, 'fixed_assets');
    try {
      const id = await this.db.transaction(async (tx) => {
        const now = this.clock.now();
        const [entry] = await tx
          .insert(journalEntries)
          .values({
            spaceId,
            entryDate: input.acquiredOn,
            description: `Activo fijo: ${input.name.trim()}`,
            currency: space.functionalCurrency,
            source: 'system',
            idempotencyKey: `${idempotencyKey}:fixed-asset`,
            requestHash,
            actorUserId: actor.id,
            createdAt: now,
          })
          .returning({ id: journalEntries.id });
        await tx.insert(journalLines).values([
          { entryId: entry!.id, lineNo: 1, accountId: fixed.id, direction: 'debit', amountMinor: cost },
          { entryId: entry!.id, lineNo: 2, accountId: funding.id, direction: 'credit', amountMinor: cost },
        ]);
        const [asset] = await tx
          .insert(fixedAssets)
          .values({
            spaceId,
            name: input.name.trim(),
            location: input.location?.trim() || null,
            acquiredOn: input.acquiredOn,
            costMinor: cost,
            fundingAccountId: funding.id,
            acquisitionEntryId: entry!.id,
            actorUserId: actor.id,
            idempotencyKey,
            requestHash,
            createdAt: now,
          })
          .returning({ id: fixedAssets.id });
        await tx.insert(depreciationPolicies).values({
          spaceId,
          assetId: asset!.id,
          version: 1,
          effectiveFrom: monthOf(input.acquiredOn),
          method: input.method,
          usefulLifeMonths: input.usefulLifeMonths,
          residualMinor: residual,
          reason: null,
          actorUserId: actor.id,
          createdAt: now,
        });
        return asset!.id;
      });
      return this.detail(actor.id, spaceId, id);
    } catch (err) {
      if (err instanceof AppError) throw err;
      if (isUniqueViolation(err)) return this.create(actor, spaceId, idempotencyKey, input);
      throw dbRefusal(err) ?? err;
    }
  }

  /**
   * FR-272, AC-27.2: a change of useful life, residual or method is a new policy version, effective from
   * the first month not yet posted. Nothing posted is touched; the months to come are reworked from there.
   */
  async changePolicy(actor: User, spaceId: string, assetId: string, input: PolicyChange): Promise<AssetDetail> {
    await this.business(actor.id, spaceId, 'ledger.post');
    const asset = await this.find(spaceId, assetId);
    if (asset.disposedOn) throw disposed();
    const { detail } = (await this.load([asset]))[0]!;
    const current = detail.policy;
    const posted = detail.schedule.rows.filter((r) => r.posted);
    const effectiveFrom = posted.length ? addMonths(posted[posted.length - 1]!.period, 1) : monthOf(asset.acquiredOn);
    const next = {
      method: input.method ?? current.method,
      usefulLifeMonths: input.usefulLifeMonths ?? current.usefulLifeMonths,
      residualMinor: input.residualMinor !== undefined ? minor(input.residualMinor) : minor(current.residualMinor),
    };
    if (next.method === current.method && next.usefulLifeMonths === current.usefulLifeMonths && next.residualMinor === minor(current.residualMinor)) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'policy_unchanged', 'Change the useful life, the residual value or the method.');
    }
    // Life is counted from acquisition: it must leave at least the month the change starts in.
    const elapsed = monthsBetween(monthOf(asset.acquiredOn), effectiveFrom);
    if (next.usefulLifeMonths <= elapsed) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'useful_life_too_short', 'The new useful life must run past the months already depreciated.', { minimumMonths: elapsed + 1 });
    }
    if (next.residualMinor > minor(detail.netBookValueMinor)) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'residual_above_book_value', 'The residual value cannot be more than what the asset is still worth on the books.', {
        netBookValueMinor: detail.netBookValueMinor,
      });
    }
    try {
      await this.db.insert(depreciationPolicies).values({
        spaceId,
        assetId,
        version: current.version + 1,
        effectiveFrom,
        ...next,
        reason: input.reason.trim(),
        actorUserId: actor.id,
        createdAt: this.clock.now(),
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new AppError(HttpStatus.CONFLICT, 'policy_changed_meanwhile', 'The policy changed while you were editing it; look again.');
      throw err;
    }
    return this.detail(actor.id, spaceId, assetId);
  }

  /**
   * FR-271: posts every month not yet posted, through a month that has ended, for every asset in use. Each
   * month is its own entry, dated the month's last day, naming the policy version it followed. Safe to run
   * again: a month already posted is not posted twice.
   */
  async run(actor: User, spaceId: string, through: string): Promise<RunResult> {
    const space = await this.business(actor.id, spaceId, 'ledger.post');
    if (through >= monthOf(this.today(space.timezone))) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'month_not_over', 'Depreciation is posted for months that have ended.');
    }
    const chart = await this.chart(spaceId);
    const expense = this.account(chart, 'depreciation_expense');
    const accumulated = this.account(chart, 'accumulated_depreciation');
    const rows = await this.db.select().from(fixedAssets).where(eq(fixedAssets.spaceId, spaceId)).orderBy(asc(fixedAssets.acquiredOn), asc(fixedAssets.createdAt));
    const loaded = await this.load(rows);
    const result: RunResult = { through, posted: [], totalMinor: '0', refused: [] };
    for (const [i, { detail }] of loaded.entries()) {
      const asset = rows[i]!;
      for (const row of detail.schedule.rows.filter((r) => !r.posted && r.period <= through)) {
        try {
          const entryId = await this.db.transaction(async (tx) => {
            const now = this.clock.now();
            const [entry] = await tx
              .insert(journalEntries)
              .values({
                spaceId,
                entryDate: lastDayOf(row.period),
                description: `Depreciación ${row.period}: ${asset.name}`,
                currency: space.functionalCurrency,
                source: 'system',
                idempotencyKey: `depreciation:${asset.id}:${row.period}`,
                requestHash: hash(['depreciation', asset.id, row.period, row.amountMinor, row.policyVersion]),
                actorUserId: actor.id,
                createdAt: now,
              })
              .returning({ id: journalEntries.id });
            const amount = minor(row.amountMinor);
            await tx.insert(journalLines).values([
              { entryId: entry!.id, lineNo: 1, accountId: expense.id, direction: 'debit', amountMinor: amount },
              { entryId: entry!.id, lineNo: 2, accountId: accumulated.id, direction: 'credit', amountMinor: amount },
            ]);
            await tx.insert(depreciationPostings).values({
              spaceId,
              assetId: asset.id,
              period: row.period,
              amountMinor: amount,
              policyVersion: row.policyVersion,
              entryId: entry!.id,
              actorUserId: actor.id,
              createdAt: now,
            });
            return entry!.id;
          });
          result.posted.push({ assetId: asset.id, period: row.period, amountMinor: row.amountMinor, entryId });
        } catch (err) {
          // Someone else posted this month just now: it is done, and this run moves on.
          if (isUniqueViolation(err)) continue;
          const refusal = dbRefusal(err);
          if (!refusal) throw err;
          result.refused.push({ assetId: asset.id, period: row.period, code: (refusal.getResponse() as { error: { code: string } }).error.code });
          break;
        }
      }
    }
    result.totalMinor = sum(result.posted.map((p) => minor(p.amountMinor))).toString();
    return result;
  }

  /**
   * FR-274: a loss of value the owner judges — recorded with their reason, labelled a judgement, never
   * worked out by UFE. It lowers the book value, and the months to come are reworked from there.
   */
  async impair(actor: User, spaceId: string, assetId: string, idempotencyKey: string, input: ImpairmentInput): Promise<AssetDetail> {
    const space = await this.business(actor.id, spaceId, 'ledger.post');
    const [replay] = await this.db
      .select()
      .from(assetImpairments)
      .where(and(eq(assetImpairments.spaceId, spaceId), eq(assetImpairments.idempotencyKey, idempotencyKey)));
    if (replay) {
      if (replay.assetId !== assetId) throw new AppError(HttpStatus.CONFLICT, 'idempotency_key_reused', 'This idempotency key was already used for another asset.');
      return this.detail(actor.id, spaceId, assetId);
    }
    const asset = await this.find(spaceId, assetId);
    if (asset.disposedOn) throw disposed();
    if (input.impairedOn > this.today(space.timezone)) throw new AppError(HttpStatus.BAD_REQUEST, 'date_in_future', 'An impairment is dated today or before.');
    if (input.impairedOn < asset.acquiredOn) throw new AppError(HttpStatus.BAD_REQUEST, 'before_acquisition', 'An impairment cannot come before the asset was acquired.');
    const { detail } = (await this.load([asset]))[0]!;
    const amount = minor(input.amountMinor);
    if (amount <= 0n || amount > minor(detail.netBookValueMinor)) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'impairment_above_book_value', 'An impairment is more than nothing and no more than the book value.', {
        netBookValueMinor: detail.netBookValueMinor,
      });
    }
    const chart = await this.chart(spaceId);
    const loss = this.account(chart, 'impairment_loss');
    const accumulated = this.account(chart, 'accumulated_depreciation');
    try {
      await this.db.transaction(async (tx) => {
        const now = this.clock.now();
        const [entry] = await tx
          .insert(journalEntries)
          .values({
            spaceId,
            entryDate: input.impairedOn,
            description: `Deterioro (juicio del dueño): ${asset.name}`,
            currency: space.functionalCurrency,
            source: 'system',
            idempotencyKey: `${idempotencyKey}:impairment`,
            requestHash: hash(['impairment', assetId, input]),
            actorUserId: actor.id,
            createdAt: now,
          })
          .returning({ id: journalEntries.id });
        await tx.insert(journalLines).values([
          { entryId: entry!.id, lineNo: 1, accountId: loss.id, direction: 'debit', amountMinor: amount },
          { entryId: entry!.id, lineNo: 2, accountId: accumulated.id, direction: 'credit', amountMinor: amount },
        ]);
        await tx.insert(assetImpairments).values({
          spaceId,
          assetId,
          impairedOn: input.impairedOn,
          amountMinor: amount,
          basis: input.basis.trim(),
          entryId: entry!.id,
          actorUserId: actor.id,
          idempotencyKey,
          createdAt: now,
        });
      });
    } catch (err) {
      if (err instanceof AppError) throw err;
      if (isUniqueViolation(err)) return this.detail(actor.id, spaceId, assetId);
      throw dbRefusal(err) ?? err;
    }
    return this.detail(actor.id, spaceId, assetId);
  }

  /**
   * FR-273, AC-27.3: the asset leaves the books — its cost and everything taken off it — against what it was
   * sold for; the difference from book value is a gain or a loss, said as one. Every month before the
   * disposal must be posted first, so the book value it is measured against is the one in the ledger.
   */
  async dispose(actor: User, spaceId: string, assetId: string, input: DisposalInput): Promise<AssetDetail> {
    const space = await this.business(actor.id, spaceId, 'ledger.post');
    const asset = await this.find(spaceId, assetId);
    if (asset.disposedOn) throw disposed();
    if (input.disposedOn > this.today(space.timezone)) throw new AppError(HttpStatus.BAD_REQUEST, 'date_in_future', 'A disposal is dated today or before.');
    if (input.disposedOn < asset.acquiredOn) throw new AppError(HttpStatus.BAD_REQUEST, 'before_acquisition', 'A disposal cannot come before the asset was acquired.');
    const proceeds = minor(input.proceedsMinor);
    const chart = await this.chart(spaceId);
    let proceedsAccount: Account | undefined;
    if (proceeds > 0n) {
      proceedsAccount = chart.find((a) => a.id === input.proceedsAccountId);
      if (!proceedsAccount || !proceedsAccount.moneyKind || proceedsAccount.isGroup || proceedsAccount.archivedAt) {
        throw new AppError(HttpStatus.BAD_REQUEST, 'proceeds_account_invalid', 'Choose the money account the sale was paid into.');
      }
    }
    const { detail } = (await this.load([asset]))[0]!;
    const disposalMonth = monthOf(input.disposedOn);
    const behind = detail.schedule.rows.filter((r) => !r.posted && r.period < disposalMonth);
    if (behind.length) {
      throw new AppError(HttpStatus.CONFLICT, 'depreciation_behind', 'Post the depreciation of the months before the disposal first.', { through: behind[behind.length - 1]!.period });
    }
    // Months posted on or after the disposal month would be depreciation of something no longer owned.
    if (detail.schedule.rows.some((r) => r.posted && r.period >= disposalMonth)) {
      throw new AppError(HttpStatus.CONFLICT, 'disposal_before_posted_month', 'Depreciation is already posted for that month or later; the disposal is dated after it.');
    }
    const cost = asset.costMinor;
    const takenOff = minor(detail.accumulatedDepreciationMinor) + minor(detail.impairedMinor);
    const bookValue = cost - takenOff;
    const gainLoss = proceeds - bookValue;
    const fixed = this.account(chart, 'fixed_assets');
    const accumulated = this.account(chart, 'accumulated_depreciation');
    const lines: { accountId: string; direction: 'debit' | 'credit'; amountMinor: bigint }[] = [];
    if (proceeds > 0n) lines.push({ accountId: proceedsAccount!.id, direction: 'debit', amountMinor: proceeds });
    if (takenOff > 0n) lines.push({ accountId: accumulated.id, direction: 'debit', amountMinor: takenOff });
    if (gainLoss < 0n) lines.push({ accountId: this.account(chart, 'disposal_loss').id, direction: 'debit', amountMinor: -gainLoss });
    lines.push({ accountId: fixed.id, direction: 'credit', amountMinor: cost });
    if (gainLoss > 0n) lines.push({ accountId: this.account(chart, 'disposal_gain').id, direction: 'credit', amountMinor: gainLoss });
    try {
      await this.db.transaction(async (tx) => {
        const now = this.clock.now();
        const [entry] = await tx
          .insert(journalEntries)
          .values({
            spaceId,
            entryDate: input.disposedOn,
            description: `Baja de activo: ${asset.name}`,
            currency: space.functionalCurrency,
            source: 'system',
            idempotencyKey: `disposal:${asset.id}`,
            requestHash: hash(['disposal', assetId, input]),
            actorUserId: actor.id,
            createdAt: now,
          })
          .returning({ id: journalEntries.id });
        await tx.insert(journalLines).values(lines.map((l, i) => ({ entryId: entry!.id, lineNo: i + 1, ...l })));
        await tx
          .update(fixedAssets)
          .set({ disposedOn: input.disposedOn, proceedsMinor: proceeds, proceedsAccountId: proceedsAccount?.id ?? null, gainLossMinor: gainLoss, disposalEntryId: entry!.id })
          .where(eq(fixedAssets.id, asset.id));
      });
    } catch (err) {
      if (err instanceof AppError) throw err;
      if (isUniqueViolation(err)) throw disposed();
      const code = (err as { code?: string }).code ?? (err as { cause?: { code?: string } }).cause?.code;
      if (code === 'UF017') throw disposed();
      throw dbRefusal(err) ?? err;
    }
    return this.detail(actor.id, spaceId, assetId);
  }

  /** Policies, postings and impairments for several assets at once, and what they add up to. */
  private async load(rows: FixedAsset[]): Promise<{ summary: AssetSummary; detail: AssetDetail }[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const [policies, postings, impairments] = await Promise.all([
      this.db.select().from(depreciationPolicies).where(inArray(depreciationPolicies.assetId, ids)).orderBy(asc(depreciationPolicies.version)),
      this.db.select().from(depreciationPostings).where(inArray(depreciationPostings.assetId, ids)).orderBy(asc(depreciationPostings.period)),
      this.db.select().from(assetImpairments).where(inArray(assetImpairments.assetId, ids)).orderBy(asc(assetImpairments.impairedOn), asc(assetImpairments.createdAt)),
    ]);
    return rows.map((asset) => {
      const mine = policies.filter((p) => p.assetId === asset.id);
      const versions: PolicyVersion[] = mine.map((p) => ({ version: p.version, effectiveFrom: p.effectiveFrom, method: p.method, usefulLifeMonths: p.usefulLifeMonths, residualMinor: p.residualMinor }));
      const posts = postings.filter((p) => p.assetId === asset.id);
      const imps = impairments.filter((i) => i.assetId === asset.id);
      const rowsOut: ScheduleRow[] = schedule({
        costMinor: asset.costMinor,
        acquiredOn: asset.acquiredOn,
        disposedOn: asset.disposedOn,
        policies: versions,
        postings: posts.map((p) => ({ period: p.period, amountMinor: p.amountMinor, policyVersion: p.policyVersion, entryId: p.entryId })),
        impairments: imps.map((i) => ({ impairedOn: i.impairedOn, amountMinor: i.amountMinor })),
      });
      const postedTotal = sum(posts.map((p) => p.amountMinor));
      const impaired = sum(imps.map((i) => i.amountMinor));
      const latest = mine[mine.length - 1]!;
      const nextRow = asset.disposedOn ? undefined : rowsOut.find((r) => r.entryId === null);
      const summary: AssetSummary = {
        id: asset.id,
        name: asset.name,
        location: asset.location,
        acquiredOn: asset.acquiredOn,
        costMinor: asset.costMinor.toString(),
        policy: policyView(latest),
        accumulatedDepreciationMinor: postedTotal.toString(),
        impairedMinor: impaired.toString(),
        netBookValueMinor: asset.disposedOn ? '0' : (asset.costMinor - postedTotal - impaired).toString(),
        nextPeriod: nextRow?.period ?? null,
        disposal: asset.disposedOn
          ? { disposedOn: asset.disposedOn, proceedsMinor: asset.proceedsMinor!.toString(), gainLossMinor: asset.gainLossMinor!.toString(), entryId: asset.disposalEntryId! }
          : null,
      };
      const planned = sum(rowsOut.filter((r) => r.entryId === null).map((r) => r.amountMinor));
      const detail: AssetDetail = {
        ...summary,
        fundingAccountId: asset.fundingAccountId,
        acquisitionEntryId: asset.acquisitionEntryId,
        policies: mine.map(policyView),
        schedule: {
          policyVersion: latest.version,
          rows: rowsOut.map((r) => ({
            period: r.period,
            policyVersion: r.policyVersion,
            amountMinor: r.amountMinor.toString(),
            accumulatedMinor: r.accumulatedMinor.toString(),
            netBookValueMinor: r.netBookValueMinor.toString(),
            posted: r.entryId !== null,
            entryId: r.entryId,
          })),
          totals: { postedMinor: postedTotal.toString(), plannedMinor: planned.toString(), scheduledMinor: (postedTotal + planned).toString() },
        },
        impairments: imps.map((i) => ({ id: i.id, impairedOn: i.impairedOn, amountMinor: i.amountMinor.toString(), basis: i.basis, label: IMPAIRMENT_LABEL, entryId: i.entryId })),
      };
      return { summary, detail };
    });
  }

  private async find(spaceId: string, assetId: string): Promise<FixedAsset> {
    const [row] = await this.db
      .select()
      .from(fixedAssets)
      .where(and(eq(fixedAssets.id, assetId), eq(fixedAssets.spaceId, spaceId)));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'asset_not_found', 'No asset with this id in the register.');
    return row;
  }

  private chart(spaceId: string): Promise<Account[]> {
    return this.db.select().from(accounts).where(eq(accounts.spaceId, spaceId));
  }

  private account(chart: Account[], key: string): Account {
    const found = chart.find((a) => a.templateKey === key);
    if (!found) throw new AppError(HttpStatus.CONFLICT, 'asset_accounts_missing', 'This business has no asset-register accounts.', { key });
    return found;
  }

  private async business(userId: string, spaceId: string, action: 'ledger.post' | 'ledger.read') {
    const space = await this.spaces.requirePermission(userId, spaceId, action);
    if (space.kind !== 'business') throw new AppError(HttpStatus.CONFLICT, 'business_only', 'The asset register belongs to a business.');
    return space;
  }

  private today(timezone: string): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(this.clock.now());
  }
}

const disposed = () => new AppError(HttpStatus.CONFLICT, 'asset_disposed', 'This asset has already left the register.');
