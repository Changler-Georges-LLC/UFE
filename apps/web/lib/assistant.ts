import type { ExplainableFigure } from '@ufe/shared';

/** E32 / US-132: the assistant's answer, as `POST /spaces/:id/assistant/explanations` returns it. */
export interface Disclosure {
  isAssistant: true;
  available: boolean;
  model: string | null;
  sees: string[];
  cannot: string[];
}

export interface Evidence {
  ref: string;
  kind: 'figure' | 'account' | 'asset' | 'line' | 'commitment';
  recordId: string | null;
  label: string;
  templateKey: string | null;
  value: string;
  date: string | null;
}

export interface ExplainView {
  disclosure: Disclosure;
  figure: { key: ExplainableFigure; label: string; value: string; asOf: string };
  evidence: Evidence[];
  outcome: 'answered' | 'withheld' | 'refused' | 'unavailable';
  explanation: { text: string; cited: string[] } | null;
  reason: string | null;
  interactionId: string;
}

/** The words split around inline citations — "[r2]" becomes a link to that record, never raw text. */
export function splitCitations(text: string): ({ text: string } | { ref: string })[] {
  const out: ({ text: string } | { ref: string })[] = [];
  let last = 0;
  for (const m of text.matchAll(/\[(r\d+)\]/g)) {
    if (m.index! > last) out.push({ text: text.slice(last, m.index) });
    out.push({ ref: m[1]! });
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out;
}

/** Where a cited record is opened. */
export function evidenceHref(e: Evidence): string | null {
  if (!e.recordId) return null;
  if (e.kind === 'line') return `/libro/asientos/${e.recordId}`;
  if (e.kind === 'account') return `/libro/cuentas/${e.recordId}`;
  if (e.kind === 'asset') return '/bienes';
  if (e.kind === 'commitment') return '/compromisos';
  return null;
}

/** US-133: a rule question's answer — cited from reviewed guidance, or refused with the official channel. */
export interface RuleAnswer {
  disclosure: Disclosure;
  question: string;
  outcome: 'answered' | 'withheld' | 'refused' | 'unavailable';
  answer: {
    text: string;
    sources: { ref: string; slug: string; title: string; institution: { name: string; url: string | null }; sources: { title: string; url: string }[]; reviewer: { name: string; role: string | null }; verifiedOn: string }[];
  } | null;
  refusal: { reason: string; channels: { name: string; url: string }[] } | null;
  topic: string;
  interactionId: string;
}

/** Inline citations of either kind — "[r2]" for a record, "[s1]" for a reviewed source. */
export function splitRefs(text: string): ({ text: string } | { ref: string })[] {
  const out: ({ text: string } | { ref: string })[] = [];
  let last = 0;
  for (const m of text.matchAll(/\[([rs]\d+)\]/g)) {
    if (m.index! > last) out.push({ text: text.slice(last, m.index) });
    out.push({ ref: m[1]! });
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out;
}

/** US-134: a purchase the assistant drafted — a draft until the person records it themselves. */
export interface AssistantDraft {
  id: string;
  isDraft: boolean;
  status: 'pending' | 'converted' | 'discarded';
  kind: 'spend';
  sourceText: string;
  proposal: { payee: string | null; spentOn: string; amountMinor: string; amountText: string; paymentAccountId: string; categoryAccountId: string };
  confidence: 'high' | 'low';
  spendId: string | null;
  createdAt: string;
}

export interface DraftResult {
  outcome: 'drafted' | 'withheld' | 'refused' | 'unavailable';
  reason: string | null;
  draft: AssistantDraft | null;
}

/** The purchase the person records from a draft — through the ordinary purchase route, as themselves. */
export function spendFromDraft(input: { payee: string; spentOn: string; amountMinor: string; paymentAccountId: string; categoryAccountId: string }) {
  return {
    ...(input.payee.trim() ? { payee: input.payee.trim() } : {}),
    spentOn: input.spentOn,
    paymentAccountId: input.paymentAccountId,
    totalMinor: input.amountMinor,
    lines: [{ categoryAccountId: input.categoryAccountId, amountMinor: input.amountMinor }],
  };
}
