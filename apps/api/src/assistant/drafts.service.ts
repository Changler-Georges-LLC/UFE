import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Locale } from '@ufe/shared';
import { and, desc, eq, gt, isNull } from 'drizzle-orm';
import { assistantMay } from '../authz/permissions';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { accounts, assistantDrafts, spends } from '../db/schema';
import { SpacesService } from '../spaces/spaces.service';
import { type Disclosure, disclosureOf } from './disclosure';
import { InteractionLog } from './interaction-log';
import { AssistantModel } from './model';

type Draft = typeof assistantDrafts.$inferSelect;

export interface DraftView {
  id: string;
  /** FR-312: true until the person records it themselves. */
  isDraft: boolean;
  status: 'pending' | 'converted' | 'discarded';
  kind: 'spend';
  sourceText: string;
  proposal: Draft['proposal'];
  confidence: 'high' | 'low';
  spendId: string | null;
  createdAt: string;
}

export interface DraftResult {
  disclosure: Disclosure;
  outcome: 'drafted' | 'withheld' | 'refused' | 'unavailable';
  reason: string | null;
  draft: DraftView | null;
  interactionId: string;
}

const SYSTEM = `You turn one sentence a person wrote about a purchase into a draft for them to check, in UFE, a personal and small-business finance app. The draft is never recorded by you; the person reviews and records it.

You are given their sentence, today's date, the accounts money can leave (refs like [a1]) and the spending categories (refs like [c1]).
- "amountText": copy the amount exactly as the person wrote it (for example "1,850" or "500"). Never compute, convert or round. If they gave no amount, set "understood" to false.
- "date": the day of the purchase as YYYY-MM-DD. "today" and "yesterday" are relative to the date you are given; an explicit day must be one the person wrote. If they gave none, use today.
- "paymentRef": the account the money left, from the list; if unclear, the most likely one, and set "confidence" to "low".
- "categoryRef": the category it was for, from the list; if unclear, set "confidence" to "low".
- "payee": who was paid, in their words, or an empty string.
- Set "understood" to false if the sentence is not about a purchase.

Return only the JSON.`;

const SCHEMA = {
  type: 'object',
  properties: {
    understood: { type: 'boolean' },
    amountText: { type: 'string' },
    date: { type: 'string' },
    paymentRef: { type: 'string' },
    categoryRef: { type: 'string' },
    payee: { type: 'string' },
    confidence: { type: 'string', enum: ['high', 'low'] },
  },
  required: ['understood', 'amountText', 'date', 'paymentRef', 'categoryRef', 'payee', 'confidence'],
  additionalProperties: false,
};

/**
 * The person's own amount, read from the words they typed — never a figure the model made. Accepts
 * "1,850", "1850", "1,850.50", "RD$500", and, in French, "1 850,50". Anything else is not read.
 */
export function typedAmountToMinor(text: string, locale: Locale): string | null {
  let s = text.replace(/RD\$|\$|DOP|€|USD|EUR/gi, '').trim();
  if (locale === 'fr') s = s.replace(/[\s  ]/g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  else s = s.replace(/,(?=\d{3}(\D|$))/g, '');
  const m = /^(\d{1,13})(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const minor = BigInt(m[1]!) * 100n + BigInt((m[2] ?? '').padEnd(2, '0') || '0');
  return minor > 0n ? minor.toString() : null;
}

/**
 * E32 / US-134 / FR-312, FR-318, FR-319, AC-32.1: drafts the person must approve. The assistant reads
 * their sentence and the space's accounts and proposes a purchase; the amount must be one they typed,
 * the accounts ones that exist. The draft lives only here — never in the books — until the person
 * records it through the ordinary purchase form; this service then only notes which purchase it became.
 */
@Injectable()
export class DraftsService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly model: AssistantModel,
    private readonly log: InteractionLog,
  ) {}

  async draft(userId: string, spaceId: string, input: { text: string; locale: Locale }): Promise<DraftResult> {
    if (!assistantMay('ledger.read')) throw new AppError(HttpStatus.FORBIDDEN, 'forbidden', 'The assistant cannot read here.');
    // Drafting for someone is only useful where they could record it themselves.
    const space = await this.spaces.requirePermission(userId, spaceId, 'ledger.post');
    const text = input.text.trim();
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(this.clock.now());
    const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    const all = await this.db
      .select({ id: accounts.id, name: accounts.name, templateKey: accounts.templateKey, type: accounts.type, moneyKind: accounts.moneyKind, isGroup: accounts.isGroup })
      .from(accounts)
      .where(and(eq(accounts.spaceId, spaceId), isNull(accounts.archivedAt)));
    const label = (a: { name: string | null; templateKey: string | null }) => a.name ?? (a.templateKey ?? '').replace(/_/g, ' ');
    const payers = all.filter((a) => a.moneyKind && !a.isGroup).map((a, i) => ({ ref: `a${i + 1}`, ...a }));
    const categories = all.filter((a) => a.type === 'expense' && !a.isGroup).map((a, i) => ({ ref: `c${i + 1}`, ...a }));
    const request = [
      `Today: ${today}`,
      'Accounts money can leave:',
      ...payers.map((a) => `[${a.ref}] ${label(a)}`),
      'Spending categories:',
      ...categories.map((c) => `[${c.ref}] ${label(c)}`),
      '',
      `Sentence: ${text}`,
    ].join('\n');
    const base = { spaceId, userId, kind: 'draft' as const, subject: text.slice(0, 500), locale: input.locale, evidenceRefs: [...payers.map((a) => a.ref), ...categories.map((c) => c.ref)], request };

    const result = await this.model.complete({ system: SYSTEM, user: request, schema: SCHEMA });
    const fail = async (outcome: DraftResult['outcome'], reason: string, model: string | null): Promise<DraftResult> => {
      const interactionId = await this.log.record({ ...base, citedRefs: [], model, outcome: outcome === 'drafted' ? 'answered' : outcome, reason, output: result.kind === 'ok' ? JSON.stringify(result.json) : null });
      return { disclosure: disclosureOf(this.model), outcome, reason, draft: null, interactionId };
    };
    if (result.kind === 'unavailable') return fail('unavailable', result.reason, this.model.name);
    if (result.kind === 'refused') return fail('refused', 'declined', result.model);

    const r = result.json as Record<string, unknown>;
    if (typeof r?.understood !== 'boolean' || typeof r.amountText !== 'string' || typeof r.date !== 'string' || typeof r.paymentRef !== 'string' || typeof r.categoryRef !== 'string' || typeof r.payee !== 'string' || (r.confidence !== 'high' && r.confidence !== 'low')) return fail('withheld', 'malformed', result.model);
    if (!r.understood) return fail('withheld', 'not_understood', result.model);
    // FR-315: the amount is the person's, as they typed it — or there is no draft.
    const amountText = r.amountText.trim();
    const amountMinor = amountText && text.includes(amountText) ? typedAmountToMinor(amountText, input.locale) : null;
    if (!amountMinor) return fail('withheld', 'amount_not_typed', result.model);
    // A day is the person's too: today, yesterday, or a day of the month they wrote.
    const date = r.date;
    const dayWritten = /^\d{4}-\d{2}-\d{2}$/.test(date) && (date === today || date === yesterday || new RegExp(`(^|\\D)0?${Number(date.slice(8))}(\\D|$)`).test(text));
    if (!dayWritten || date > today) return fail('withheld', 'date_not_typed', result.model);
    const payer = payers.find((a) => a.ref === r.paymentRef);
    const category = categories.find((c) => c.ref === r.categoryRef);
    if (!payer || !category) return fail('withheld', 'unknown_account', result.model);

    const interactionId = await this.log.record({ ...base, citedRefs: [payer.ref, category.ref], model: result.model, outcome: 'answered', reason: null, output: JSON.stringify(result.json) });
    const [row] = await this.db
      .insert(assistantDrafts)
      .values({
        spaceId,
        userId,
        interactionId,
        kind: 'spend',
        sourceText: text,
        proposal: { payee: r.payee.trim() || null, spentOn: date, amountMinor, amountText, paymentAccountId: payer.id, categoryAccountId: category.id },
        confidence: r.confidence,
        createdAt: this.clock.now(),
      })
      .returning();
    return { disclosure: disclosureOf(this.model), outcome: 'drafted', reason: null, draft: view(row!), interactionId };
  }

  /** The person's own drafts still waiting for them. */
  async pending(userId: string, spaceId: string): Promise<DraftView[]> {
    await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const rows = await this.db
      .select()
      .from(assistantDrafts)
      .where(and(eq(assistantDrafts.spaceId, spaceId), eq(assistantDrafts.userId, userId), eq(assistantDrafts.status, 'pending')))
      .orderBy(desc(assistantDrafts.createdAt));
    return rows.map(view);
  }

  /**
   * FR-312 / FR-318: the person recorded a purchase from this draft, through the ordinary form, as
   * themselves. This only notes which purchase it became — it records nothing. The purchase must be
   * theirs, in this space, recorded after the draft was made, and not already claimed by another draft.
   */
  async converted(userId: string, spaceId: string, draftId: string, spendId: string): Promise<DraftView> {
    await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const draft = await this.mine(userId, spaceId, draftId);
    if (draft.status !== 'pending') throw new AppError(HttpStatus.CONFLICT, 'draft_settled', 'This draft was already recorded or thrown away.');
    const [spend] = await this.db
      .select({ id: spends.id })
      .from(spends)
      .where(and(eq(spends.id, spendId), eq(spends.spaceId, spaceId), eq(spends.actorUserId, userId), gt(spends.createdAt, draft.createdAt)));
    if (!spend) throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'spend_not_yours', 'That purchase is not one you recorded from this draft.');
    const [claimed] = await this.db.select({ id: assistantDrafts.id }).from(assistantDrafts).where(eq(assistantDrafts.spendId, spendId));
    if (claimed) throw new AppError(HttpStatus.CONFLICT, 'spend_already_linked', 'That purchase is already linked to another draft.');
    const [row] = await this.db
      .update(assistantDrafts)
      .set({ status: 'converted', isDraft: false, spendId, decidedAt: this.clock.now() })
      .where(and(eq(assistantDrafts.id, draftId), eq(assistantDrafts.status, 'pending')))
      .returning();
    if (!row) throw new AppError(HttpStatus.CONFLICT, 'draft_settled', 'This draft was already recorded or thrown away.');
    return view(row);
  }

  /** Thrown away: it stays a draft, never recorded, kept as it was. */
  async discard(userId: string, spaceId: string, draftId: string): Promise<DraftView> {
    await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    await this.mine(userId, spaceId, draftId);
    const [row] = await this.db
      .update(assistantDrafts)
      .set({ status: 'discarded', decidedAt: this.clock.now() })
      .where(and(eq(assistantDrafts.id, draftId), eq(assistantDrafts.status, 'pending')))
      .returning();
    if (!row) throw new AppError(HttpStatus.CONFLICT, 'draft_settled', 'This draft was already recorded or thrown away.');
    return view(row);
  }

  private async mine(userId: string, spaceId: string, draftId: string): Promise<Draft> {
    const [row] = await this.db.select().from(assistantDrafts).where(and(eq(assistantDrafts.id, draftId), eq(assistantDrafts.spaceId, spaceId), eq(assistantDrafts.userId, userId)));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'draft_not_found', 'No draft of yours with this id here.');
    return row;
  }
}

const view = (d: Draft): DraftView => ({
  id: d.id,
  isDraft: d.isDraft,
  status: d.status,
  kind: d.kind,
  sourceText: d.sourceText,
  proposal: d.proposal,
  confidence: d.confidence,
  spendId: d.spendId,
  createdAt: d.createdAt.toISOString(),
});
