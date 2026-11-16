import type { Locale } from './locale';

/**
 * E32: the assistant. It explains, summarises, drafts and classifies. It never computes a figure,
 * never writes a financial record, and never sends, approves or asserts an outcome (FR-314–FR-319).
 */

/** US-132: the figures it can explain — each worked out by the product, never by the model. */
export const EXPLAINABLE_FIGURES = ['net_worth', 'liquidity', 'resilience', 'account_balance'] as const;
export type ExplainableFigure = (typeof EXPLAINABLE_FIGURES)[number];

/** FR-316: what the person is told, every time — as codes the web words in their language. */
export const ASSISTANT_SEES = ['active_space_records', 'figures_you_can_read'] as const;
export const ASSISTANT_CANNOT = ['post_or_change', 'compute_figures', 'send_or_approve', 'see_private_records', 'decide_for_authorities'] as const;

/** How an interaction ended (FR-317), and so what the page shows. */
export const ASSISTANT_OUTCOMES = ['answered', 'withheld', 'refused', 'unavailable'] as const;
export type AssistantOutcome = (typeof ASSISTANT_OUTCOMES)[number];

const EXPONENTS: Record<string, number> = { DOP: 2, USD: 2, EUR: 2 };

/**
 * Integer minor units as money in the reader's language — the same text the web shows, so the
 * assistant is handed amounts exactly as the person reads them, and its words can be checked
 * against them character for character.
 */
export function formatMoney(minor: string, currency: string, locale: Locale): string {
  const exponent = EXPONENTS[currency] ?? 2;
  const negative = minor.startsWith('-');
  const digits = (negative ? minor.slice(1) : minor).padStart(exponent + 1, '0');
  const decimalString = `${negative ? '-' : ''}${digits.slice(0, -exponent) || '0'}.${digits.slice(-exponent)}`;
  return new Intl.NumberFormat(locale === 'es' ? 'es-DO' : locale, { style: 'currency', currency, minimumFractionDigits: exponent, maximumFractionDigits: exponent }).format(
    decimalString as unknown as number,
  );
}

/** US-133: what a rule question is about — the guidance categories, or none of them. */
export const RULE_TOPICS = ['registration', 'invoicing', 'contributions', 'complaints', 'common_errors', 'credit', 'other'] as const;
export type RuleTopic = (typeof RULE_TOPICS)[number];

/**
 * FR-313 / AC-32.2: where a person is sent when the assistant has no reviewed source to cite — the
 * institution that actually decides, at its own address. Never a guess in its place.
 */
export const OFFICIAL_CHANNELS: Record<RuleTopic, { name: string; url: string }[]> = {
  registration: [{ name: 'Dirección General de Impuestos Internos (DGII)', url: 'https://dgii.gov.do' }],
  invoicing: [{ name: 'Dirección General de Impuestos Internos (DGII)', url: 'https://dgii.gov.do' }],
  contributions: [{ name: 'Tesorería de la Seguridad Social (TSS)', url: 'https://www.tss.gob.do' }],
  complaints: [{ name: 'Pro Consumidor', url: 'https://proconsumidor.gob.do' }],
  common_errors: [{ name: 'Dirección General de Impuestos Internos (DGII)', url: 'https://dgii.gov.do' }],
  credit: [{ name: 'Superintendencia de Bancos de la República Dominicana', url: 'https://sb.gob.do' }],
  other: [
    { name: 'Dirección General de Impuestos Internos (DGII)', url: 'https://dgii.gov.do' },
    { name: 'Tesorería de la Seguridad Social (TSS)', url: 'https://www.tss.gob.do' },
    { name: 'Pro Consumidor', url: 'https://proconsumidor.gob.do' },
    { name: 'Superintendencia de Bancos de la República Dominicana', url: 'https://sb.gob.do' },
  ],
};
