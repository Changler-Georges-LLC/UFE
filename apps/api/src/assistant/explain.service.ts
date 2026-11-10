import { HttpStatus, Injectable } from '@nestjs/common';
import { ASSISTANT_CANNOT, ASSISTANT_SEES, type AssistantOutcome, type ExplainableFigure, FORBIDDEN_RECOMMENDATION_TERMS, formatMoney, type Locale } from '@ufe/shared';
import { NetWorthService } from '../assets/net-worth.service';
import { assistantMay } from '../authz/permissions';
import { AppError } from '../common/errors';
import { DrillDownService } from '../ledger/drilldown.service';
import { PositionService } from '../position/position.service';
import { SpacesService } from '../spaces/spaces.service';
import { badCitations, ungroundedNumbers } from './grounding';
import { InteractionLog } from './interaction-log';
import { AssistantModel } from './model';

/** One record the explanation may rest on, as the person would read it. */
export interface Evidence {
  ref: string;
  kind: 'figure' | 'account' | 'asset' | 'line' | 'commitment';
  /** The record it points to, for a link; null for a figure's part the product worked out. */
  recordId: string | null;
  label: string;
  /** A built-in account's key, so the page can show its name in the reader's language. */
  templateKey: string | null;
  /** Already formatted in the reader's language — the only way a number reaches the model. */
  value: string;
  date: string | null;
}

export interface Disclosure {
  /** FR-316: always true — the person is told they are reading an assistant. */
  isAssistant: true;
  available: boolean;
  model: string | null;
  sees: readonly string[];
  cannot: readonly string[];
}

export interface ExplainView {
  disclosure: Disclosure;
  /** The figure as the product worked it out — never from the model (FR-315). */
  figure: { key: ExplainableFigure; label: string; value: string; asOf: string };
  evidence: Evidence[];
  outcome: AssistantOutcome;
  /** Present only when answered: the words, and which records they cite. */
  explanation: { text: string; cited: string[] } | null;
  /** Why it was withheld, refused or unavailable — codes the web words. */
  reason: string | null;
  interactionId: string;
}

const SYSTEM = `You explain one figure from a person's own financial records in UFE, a personal and small-business finance app. You are an assistant: you explain. You never advise, recommend, judge, compute or decide.

Rules:
- Use only the records you are given. Every sentence rests on records; cite them inline by their ref, like [r2].
- Do not calculate. Do not write any number that is not written exactly in the records — no totals, differences, percentages or counts of your own. Copy amounts exactly as they are written.
- If the records do not explain the figure, say so plainly instead of guessing.
- No recommendations, no "should", no judgement of good or bad, no comparison with other people.
- Write in the language you are asked for, in plain words a non-accountant understands, in two to five short sentences.

Return JSON with "explanation" (the text, with refs inline) and "cited" (every ref you used).`;

const SCHEMA = {
  type: 'object',
  properties: { explanation: { type: 'string' }, cited: { type: 'array', items: { type: 'string' } } },
  required: ['explanation', 'cited'],
  additionalProperties: false,
};

const LANGUAGE: Record<Locale, string> = { es: 'Spanish (Dominican Republic)', en: 'English', fr: 'French' };

const LABELS: Record<Locale, Record<string, string>> = {
  es: { net_worth: 'Patrimonio', liquidity: 'Dinero disponible', resilience: 'Meses que cubre tu dinero', account_balance: 'Saldo de la cuenta', assets: 'Lo que tienes', liabilities: 'Lo que debes', unvalued: 'sin valor registrado', reserves: 'Dinero disponible', monthly: 'Compromisos de un mes', months: '{n} meses', balance: 'Saldo', perMonth: 'al mes' },
  en: { net_worth: 'Net worth', liquidity: 'Money available', resilience: 'Months your money covers', account_balance: 'Account balance', assets: 'What you own', liabilities: 'What you owe', unvalued: 'no value recorded', reserves: 'Money available', monthly: 'One month of commitments', months: '{n} months', balance: 'Balance', perMonth: 'a month' },
  fr: { net_worth: 'Patrimoine', liquidity: 'Argent disponible', resilience: 'Mois couverts par votre argent', account_balance: 'Solde du compte', assets: 'Ce que vous possédez', liabilities: 'Ce que vous devez', unvalued: 'sans valeur enregistrée', reserves: 'Argent disponible', monthly: 'Un mois d’engagements', months: '{n} mois', balance: 'Solde', perMonth: 'par mois' },
};

/**
 * E32 / US-132 / FR-312–FR-317: a figure explained in plain words, resting on the records behind it.
 * The product works the figure out and gathers its records; the model only puts them into words. Its
 * words are shown only if every number in them was in the records and every citation names one —
 * otherwise the answer is withheld, and the records are shown on their own. Every interaction is kept.
 */
@Injectable()
export class ExplainService {
  constructor(
    private readonly spaces: SpacesService,
    private readonly netWorth: NetWorthService,
    private readonly position: PositionService,
    private readonly drill: DrillDownService,
    private readonly model: AssistantModel,
    private readonly log: InteractionLog,
  ) {}

  disclosure(): Disclosure {
    return { isAssistant: true, available: this.model.name !== null, model: this.model.name, sees: ASSISTANT_SEES, cannot: ASSISTANT_CANNOT };
  }

  async explain(userId: string, spaceId: string, input: { figure: ExplainableFigure; accountId?: string; locale: Locale }): Promise<ExplainView> {
    // FR-314: the assistant acts only with what its own principal holds — reading — and only where the person may read.
    if (!assistantMay('ledger.read')) throw new AppError(HttpStatus.FORBIDDEN, 'forbidden', 'The assistant cannot read here.');
    const space = await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const { figure, evidence } = await this.gather(userId, spaceId, space.functionalCurrency, input);
    const request = this.prompt(figure, evidence, input.locale);
    const base = { spaceId, userId, kind: 'explain' as const, subject: input.accountId ? `${input.figure}:${input.accountId}` : input.figure, locale: input.locale, evidenceRefs: evidence.map((e) => e.ref), request };

    const result = await this.model.complete({ system: SYSTEM, user: request, schema: SCHEMA });
    const finish = async (outcome: AssistantOutcome, reason: string | null, explanation: ExplainView['explanation'], model: string | null): Promise<ExplainView> => {
      const interactionId = await this.log.record({ ...base, citedRefs: explanation?.cited ?? [], model, outcome, reason, output: result.kind === 'ok' ? JSON.stringify(result.json) : null });
      return { disclosure: this.disclosure(), figure, evidence, outcome, explanation, reason, interactionId };
    };

    if (result.kind === 'unavailable') return finish('unavailable', result.reason, null, this.model.name);
    if (result.kind === 'refused') return finish('refused', result.category ?? 'declined', null, result.model);

    const parsed = result.json as { explanation?: unknown; cited?: unknown };
    if (typeof parsed?.explanation !== 'string' || !Array.isArray(parsed.cited) || !parsed.cited.every((c) => typeof c === 'string')) return finish('withheld', 'malformed', null, result.model);
    const text = parsed.explanation.trim();
    const cited = [...new Set(parsed.cited as string[])];
    // The checks that keep a generated number, an invented source or advice from reaching the person.
    const citations = badCitations(cited, evidence.map((e) => e.ref));
    if (citations) return finish('withheld', citations.length ? 'unknown_citation' : 'uncited', null, result.model);
    const unrefd = (s: string) => s.replace(/\[?r\d+\]?/g, ' ');
    const stray = ungroundedNumbers(unrefd(text), unrefd(request));
    if (stray.length) return finish('withheld', 'ungrounded_number', null, result.model);
    if (FORBIDDEN_RECOMMENDATION_TERMS.some((re) => re.test(text))) return finish('withheld', 'recommendation', null, result.model);
    return finish('answered', null, { text, cited }, result.model);
  }

  private prompt(figure: ExplainView['figure'], evidence: Evidence[], locale: Locale): string {
    const lines = evidence.map((e) => `[${e.ref}] ${e.label}: ${e.value}${e.date ? ` (${e.date})` : ''}`);
    return [`Language: ${LANGUAGE[locale]}`, `Figure to explain: ${figure.label} = ${figure.value}, as of ${figure.asOf}.`, 'Records:', ...lines].join('\n');
  }

  /** The figure, worked out by the product's own services, and the records it is made of. */
  private async gather(userId: string, spaceId: string, currency: string, input: { figure: ExplainableFigure; accountId?: string; locale: Locale }): Promise<{ figure: ExplainView['figure']; evidence: Evidence[] }> {
    const L = LABELS[input.locale];
    const money = (minor: string) => formatMoney(minor, currency, input.locale);
    const tag = input.locale === 'es' ? 'es-DO' : input.locale;
    const day = (iso: string) => new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso.slice(0, 10)}T00:00:00Z`));
    const evidence: Evidence[] = [];
    const add = (e: Omit<Evidence, 'ref' | 'templateKey'> & { templateKey?: string | null }) => evidence.push({ ref: `r${evidence.length + 1}`, templateKey: null, ...e });
    // A built-in account has no name of its own; the model reads its key in words, the page shows its name.
    const accountLabel = (a: { name: string | null; templateKey: string | null; code: string }) => a.name ?? (a.templateKey ? a.templateKey.replace(/_/g, ' ') : a.code);

    if (input.figure === 'account_balance') {
      if (!input.accountId) throw new AppError(HttpStatus.BAD_REQUEST, 'account_required', 'Say which account.');
      const d = await this.drill.lines(userId, spaceId, input.accountId, { limit: 15, order: 'newest' });
      add({ kind: 'account', recordId: d.account.id, templateKey: d.account.name ? null : d.account.templateKey, label: `${L.balance} · ${accountLabel(d.account)}`, value: money(d.balanceMinor), date: null });
      for (const l of d.lines) add({ kind: 'line', recordId: l.entryId, label: l.description, value: `${money(l.effectMinor)} → ${money(l.runningBalanceMinor)}`, date: day(l.date) });
      const asOf = d.lines[0]?.date ?? new Date().toISOString().slice(0, 10);
      return { figure: { key: 'account_balance', label: `${L.account_balance} · ${accountLabel(d.account)}`, value: money(d.balanceMinor), asOf: day(asOf) }, evidence };
    }

    if (input.figure === 'resilience') {
      const p = await this.position.view(userId, spaceId);
      const r = p.resilience;
      const months = r.months ? L.months!.replace('{n}', new Intl.NumberFormat(tag, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(Number(r.months))) : '—';
      add({ kind: 'figure', recordId: null, label: L.reserves!, value: money(r.reservesMinor), date: null });
      add({ kind: 'figure', recordId: null, label: L.monthly!, value: money(r.monthlyCommittedMinor), date: null });
      for (const a of p.liquidity.accounts) add({ kind: 'account', recordId: a.id, templateKey: a.name ? null : a.templateKey, label: accountLabel(a), value: money(a.balanceMinor), date: null });
      for (const c of r.commitments) add({ kind: 'commitment', recordId: c.obligationId, label: c.payee, value: `${money(c.monthlyMinor)} ${L.perMonth}`, date: null });
      return { figure: { key: 'resilience', label: L.resilience!, value: months, asOf: day(p.asOf) }, evidence };
    }

    const nw = await this.netWorth.compute(userId, spaceId);
    if (input.figure === 'liquidity') {
      const money_ = nw.accounts.assets.filter((a) => a.moneyKind && a.moneyKind !== 'credit_card');
      const total = money_.reduce((s, a) => s + BigInt(a.balanceMinor), 0n).toString();
      for (const a of money_) add({ kind: 'account', recordId: a.id, templateKey: a.name ? null : a.templateKey, label: accountLabel(a), value: money(a.balanceMinor), date: null });
      return { figure: { key: 'liquidity', label: L.liquidity!, value: money(total), asOf: day(nw.asOf) }, evidence };
    }

    add({ kind: 'figure', recordId: null, label: L.assets!, value: money(nw.assetsMinor), date: null });
    add({ kind: 'figure', recordId: null, label: L.liabilities!, value: money(nw.liabilitiesMinor), date: null });
    for (const a of nw.accounts.assets) add({ kind: 'account', recordId: a.id, templateKey: a.name ? null : a.templateKey, label: accountLabel(a), value: money(a.balanceMinor), date: null });
    for (const a of nw.accounts.liabilities) add({ kind: 'account', recordId: a.id, templateKey: a.name ? null : a.templateKey, label: accountLabel(a), value: money(a.balanceMinor), date: null });
    for (const a of nw.register.assets) add({ kind: 'asset', recordId: a.id, label: a.description, value: a.amountMinor === null ? L.unvalued! : money(a.amountMinor), date: a.valuedOn ? day(a.valuedOn) : null });
    return { figure: { key: 'net_worth', label: L.net_worth!, value: money(nw.netWorthMinor), asOf: day(nw.asOf) }, evidence };
  }
}
