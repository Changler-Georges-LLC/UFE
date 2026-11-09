import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { convertMinor, MONETARY_TEMPLATE_KEYS, parseRate } from '@ufe/shared';
import { and, asc, desc, eq, gt, inArray, lte, sql } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { Account, accounts, fxPolicies, fxPolicyAccounts, fxRevaluations, journalEntries, journalLines, User } from '../db/schema';
import { lastDayOf, monthOf } from '../fixed-assets/schedule';
import { dbRefusal, isControlAccount, isUniqueViolation } from '../ledger/ledger.service';
import { SpacesService } from '../spaces/spaces.service';

export interface PolicyInput {
  accountIds: string[];
  rateSource: string;
  postingAccountId: string;
}

export interface PolicyView {
  version: number;
  rateSource: string;
  postingAccountId: string;
  accountIds: string[];
  createdAt: string;
}

export interface ForeignBalance {
  accountId: string;
  currency: string;
  /** In the account's own currency. */
  foreignMinor: string;
  /** What the books carry it at, in the functional currency. */
  bookMinor: string;
}

export interface RevaluationView {
  id: string;
  month: string;
  currency: string;
  rate: string;
  rateSource: string;
  policyVersion: number;
  entryId: string | null;
  lines: { accountId: string; foreignMinor: string; bookBeforeMinor: string; bookAfterMinor: string; adjustmentMinor: string }[];
  /** Positive: the books gained in pesos; negative: they lost. */
  netMinor: string;
  createdAt: string;
}

export interface FxView {
  functionalCurrency: string;
  policy: PolicyView | null;
  policies: PolicyView[];
  balances: ForeignBalance[];
  revaluations: RevaluationView[];
}

/** FR-278, AC-27.5: money held or owed — never stock, an asset in use, equity, income or an expense. */
export const isMonetary = (a: Pick<Account, 'moneyKind' | 'templateKey' | 'isGroup'>) =>
  !a.isGroup && (a.moneyKind !== null || (MONETARY_TEMPLATE_KEYS as readonly string[]).includes(a.templateKey ?? ''));

const nonMonetary = (accountId: string) =>
  new AppError(HttpStatus.BAD_REQUEST, 'non_monetary_item', 'Only money held or owed in another currency is revalued; this is not a monetary item.', { accountId });

/** Assets are carried debit-positive; what is owed, credit-positive. */
const signed = (a: Pick<Account, 'type'>, debitMinusCredit: bigint) => (a.type === 'asset' ? debitMinusCredit : -debitMinusCredit);

/**
 * E27 / US-120 / FR-277, FR-278: revaluing what a business holds or owes in other currencies at a month's
 * close. A policy names the balances, the rate's source and the account the difference goes to; each run
 * writes one new entry per currency and touches no entry before it (AC-27.4). A non-monetary item is
 * never revalued — asked to, the answer is a typed refusal (AC-27.5), and the database refuses it too.
 */
@Injectable()
export class FxService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
  ) {}

  async view(userId: string, spaceId: string): Promise<FxView> {
    const space = await this.business(userId, spaceId, 'ledger.read');
    const policies = await this.policies(spaceId);
    const chart = await this.chart(spaceId);
    const foreign = chart.filter((a) => a.currency !== space.functionalCurrency && !a.isGroup);
    const balances = await this.balancesAsOf(foreign, null);
    const revaluations = await this.db.select().from(fxRevaluations).where(eq(fxRevaluations.spaceId, spaceId)).orderBy(desc(fxRevaluations.month), asc(fxRevaluations.currency));
    const versionOf = new Map(policies.map((p) => [p.id, p.version]));
    return {
      functionalCurrency: space.functionalCurrency,
      policy: policies.length ? policies[policies.length - 1]!.view : null,
      policies: policies.map((p) => p.view),
      balances: foreign.map((a) => ({ accountId: a.id, currency: a.currency, ...balances.get(a.id)! })).map(({ accountId, currency, foreign: f, book }) => ({
        accountId,
        currency,
        foreignMinor: f.toString(),
        bookMinor: book.toString(),
      })),
      revaluations: revaluations.map((r) => ({
        id: r.id,
        month: r.month,
        currency: r.currency,
        rate: r.rate,
        rateSource: r.rateSource,
        policyVersion: versionOf.get(r.policyId)!,
        entryId: r.entryId,
        lines: r.lines,
        netMinor: r.lines.reduce((s, l) => s + BigInt(l.adjustmentMinor), 0n).toString(),
        createdAt: r.createdAt.toISOString(),
      })),
    };
  }

  /** FR-277: a new version of the policy — the balances by name, the rate's source, the posting account. */
  async setPolicy(actor: User, spaceId: string, input: PolicyInput): Promise<FxView> {
    const space = await this.business(actor.id, spaceId, 'ledger.post');
    const chart = await this.chart(spaceId);
    const ids = [...new Set(input.accountIds)];
    for (const id of ids) {
      const a = chart.find((x) => x.id === id);
      if (!a) throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_found', 'No such account in this space.', { accountId: id });
      // AC-27.5: the typed refusal comes first — a non-monetary item is never revalued, whatever its currency.
      if (!isMonetary(a)) throw nonMonetary(id);
      if (a.currency === space.functionalCurrency) {
        throw new AppError(HttpStatus.BAD_REQUEST, 'not_foreign_currency', 'This balance is already in the space’s own currency; there is nothing to revalue.', { accountId: id });
      }
    }
    const posting = chart.find((a) => a.id === input.postingAccountId);
    if (!posting || posting.isGroup || posting.archivedAt || isControlAccount(posting) || !['income', 'expense'].includes(posting.type)) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'posting_account_invalid', 'Choose the income or expense account the difference is posted to.');
    }
    const current = (await this.policies(spaceId)).at(-1);
    try {
      await this.db.transaction(async (tx) => {
        const [policy] = await tx
          .insert(fxPolicies)
          .values({ spaceId, version: (current?.version ?? 0) + 1, rateSource: input.rateSource.trim(), postingAccountId: posting.id, actorUserId: actor.id, createdAt: this.clock.now() })
          .returning({ id: fxPolicies.id });
        if (ids.length) await tx.insert(fxPolicyAccounts).values(ids.map((accountId) => ({ spaceId, policyId: policy!.id, accountId })));
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new AppError(HttpStatus.CONFLICT, 'policy_changed_meanwhile', 'The policy changed while you were editing it; look again.');
      if (code(err) === 'UF020') throw nonMonetary(ids[0]!);
      throw err;
    }
    return this.view(actor.id, spaceId);
  }

  /**
   * FR-278, AC-27.4: revalues every balance the policy names, at the closing rate of a month that has
   * ended — one new entry per currency, dated the month's last day, carrying the rate and its source.
   * Each balance's dollars stay as they are; only what the books carry them at moves.
   */
  async revalue(actor: User, spaceId: string, month: string, rates: Record<string, string>): Promise<FxView> {
    const space = await this.business(actor.id, spaceId, 'ledger.post');
    if (month >= monthOf(this.today(space.timezone))) throw new AppError(HttpStatus.BAD_REQUEST, 'month_not_over', 'Revaluation is at the close of a month that has ended.');
    const policy = (await this.policies(spaceId)).at(-1);
    if (!policy || policy.view.accountIds.length === 0) throw new AppError(HttpStatus.CONFLICT, 'policy_required', 'Name the balances, the rate source and the posting account first.');
    const chart = await this.chart(spaceId);
    const named = policy.view.accountIds.map((id) => chart.find((a) => a.id === id)!);
    // Checked again here: whatever the policy says, a non-monetary item is not revalued.
    for (const a of named) if (!isMonetary(a)) throw nonMonetary(a.id);
    const currencies = [...new Set(named.map((a) => a.currency))].sort();
    for (const c of currencies) {
      if (!rates[c] || parseRate(rates[c]!) === null) throw new AppError(HttpStatus.BAD_REQUEST, 'rate_missing', 'Give the closing rate for each currency.', { currency: c });
    }
    const later = await this.db
      .select({ month: fxRevaluations.month, currency: fxRevaluations.currency })
      .from(fxRevaluations)
      .where(and(eq(fxRevaluations.spaceId, spaceId), inArray(fxRevaluations.currency, currencies), gt(fxRevaluations.month, month)));
    if (later.length) throw new AppError(HttpStatus.CONFLICT, 'later_revaluation_exists', 'A later month is already revalued; revalue months in order.', { month: later[0]!.month });
    const done = await this.db
      .select({ currency: fxRevaluations.currency })
      .from(fxRevaluations)
      .where(and(eq(fxRevaluations.spaceId, spaceId), eq(fxRevaluations.month, month), inArray(fxRevaluations.currency, currencies)));
    if (done.length) throw new AppError(HttpStatus.CONFLICT, 'already_revalued', 'This month is already revalued for that currency.', { currency: done[0]!.currency });

    const closing = lastDayOf(month);
    const balances = await this.balancesAsOf(named, closing);
    try {
      await this.db.transaction(async (tx) => {
        for (const currency of currencies) {
          const rate = rates[currency]!;
          const lines = named
            .filter((a) => a.currency === currency)
            .map((a) => {
              const { foreign, book } = balances.get(a.id)!;
              const after = convertMinor(foreign, rate);
              return { account: a, foreign, before: book, after, adjustment: after - book };
            });
          const moving = lines.filter((l) => l.adjustment !== 0n);
          let entryId: string | null = null;
          if (moving.length) {
            // An asset worth more, or a debt worth less, is a gain; the posting account takes the net.
            const debit = (l: (typeof moving)[number]) => (l.account.type === 'asset' ? l.adjustment > 0n : l.adjustment < 0n);
            const gain = moving.reduce((s, l) => s + (l.account.type === 'asset' ? l.adjustment : -l.adjustment), 0n);
            // The foreign account's lines move pesos only: their foreign amount is zero, so the dollars stay put.
            const out: { accountId: string; direction: 'debit' | 'credit'; amountMinor: bigint; foreignAmountMinor: bigint | null }[] = moving.map((l) => ({
              accountId: l.account.id,
              direction: debit(l) ? 'debit' : 'credit',
              amountMinor: l.adjustment < 0n ? -l.adjustment : l.adjustment,
              foreignAmountMinor: 0n,
            }));
            if (gain !== 0n) out.push({ accountId: policy.view.postingAccountId, direction: gain > 0n ? 'credit' : 'debit', amountMinor: gain < 0n ? -gain : gain, foreignAmountMinor: null });
            const [entry] = await tx
              .insert(journalEntries)
              .values({
                spaceId,
                entryDate: closing,
                description: `Revaluación ${currency} al cierre de ${month}`,
                currency: space.functionalCurrency,
                source: 'system',
                idempotencyKey: `fx-revaluation:${month}:${currency}`,
                requestHash: `${currency}:${rate}`,
                actorUserId: actor.id,
                transactionCurrency: currency,
                fxRate: rate,
                rateSource: policy.view.rateSource,
                createdAt: this.clock.now(),
              })
              .returning({ id: journalEntries.id });
            await tx.insert(journalLines).values(out.map((l, i) => ({ entryId: entry!.id, lineNo: i + 1, ...l })));
            entryId = entry!.id;
          }
          await tx.insert(fxRevaluations).values({
            spaceId,
            policyId: policy.id,
            month,
            currency,
            rate,
            rateSource: policy.view.rateSource,
            entryId,
            lines: lines.map((l) => ({
              accountId: l.account.id,
              foreignMinor: l.foreign.toString(),
              bookBeforeMinor: l.before.toString(),
              bookAfterMinor: l.after.toString(),
              adjustmentMinor: l.adjustment.toString(),
            })),
            actorUserId: actor.id,
            createdAt: this.clock.now(),
          });
        }
      });
    } catch (err) {
      if (err instanceof AppError) throw err;
      if (isUniqueViolation(err)) throw new AppError(HttpStatus.CONFLICT, 'already_revalued', 'This month is already revalued.');
      throw dbRefusal(err) ?? err;
    }
    return this.view(actor.id, spaceId);
  }

  /** Each account's balance in its own currency and in the books, through a date (or everything). */
  private async balancesAsOf(list: Account[], through: string | null): Promise<Map<string, { foreign: bigint; book: bigint }>> {
    const out = new Map(list.map((a) => [a.id, { foreign: 0n, book: 0n }]));
    if (list.length === 0) return out;
    const rows = await this.db
      .select({
        accountId: journalLines.accountId,
        book: sql<string>`coalesce(sum(case when ${journalLines.direction} = 'debit' then ${journalLines.amountMinor} else -${journalLines.amountMinor} end), 0)::text`,
        foreign: sql<string>`coalesce(sum(case when ${journalLines.direction} = 'debit' then ${journalLines.foreignAmountMinor} else -${journalLines.foreignAmountMinor} end), 0)::text`,
      })
      .from(journalLines)
      .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
      .where(
        and(
          inArray(
            journalLines.accountId,
            list.map((a) => a.id),
          ),
          ...(through ? [lte(journalEntries.entryDate, through)] : []),
        ),
      )
      .groupBy(journalLines.accountId);
    for (const r of rows) {
      const a = list.find((x) => x.id === r.accountId)!;
      out.set(r.accountId, { foreign: signed(a, BigInt(r.foreign)), book: signed(a, BigInt(r.book)) });
    }
    return out;
  }

  private async policies(spaceId: string) {
    const rows = await this.db.select().from(fxPolicies).where(eq(fxPolicies.spaceId, spaceId)).orderBy(asc(fxPolicies.version));
    const named = rows.length
      ? await this.db
          .select()
          .from(fxPolicyAccounts)
          .where(
            inArray(
              fxPolicyAccounts.policyId,
              rows.map((r) => r.id),
            ),
          )
      : [];
    return rows.map((p) => ({
      id: p.id,
      version: p.version,
      view: {
        version: p.version,
        rateSource: p.rateSource,
        postingAccountId: p.postingAccountId,
        accountIds: named.filter((n) => n.policyId === p.id).map((n) => n.accountId),
        createdAt: p.createdAt.toISOString(),
      } satisfies PolicyView,
    }));
  }

  private chart(spaceId: string): Promise<Account[]> {
    return this.db.select().from(accounts).where(eq(accounts.spaceId, spaceId));
  }

  private async business(userId: string, spaceId: string, action: 'ledger.post' | 'ledger.read') {
    const space = await this.spaces.requirePermission(userId, spaceId, action);
    if (space.kind !== 'business') throw new AppError(HttpStatus.CONFLICT, 'business_only', 'Revaluation belongs to a business.');
    return space;
  }

  private today(timezone: string): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(this.clock.now());
  }
}

const code = (err: unknown) => (err as { code?: string }).code ?? (err as { cause?: { code?: string } }).cause?.code;
