/**
 * E16: a tax profile is a category the taxpayer stated and can defend, never one the platform inferred.
 * A short questionnaire asks only what the DGII registered — never what the business does — and each
 * answer is matched to a row of the `tax_applicability` rule set. Any "I don't know" makes the result
 * indeterminate, and the question it stopped on is named with the official channel (FR-176).
 */

export const TAX_QUESTIONS = ['legal_form', 'regime', 'itbis'] as const;
export type TaxQuestion = (typeof TAX_QUESTIONS)[number];

export const TAX_ANSWER_OPTIONS = {
  legal_form: ['individual', 'company', 'unsure'],
  regime: ['ordinary', 'rst', 'unsure'],
  itbis: ['yes', 'no', 'unsure'],
} as const satisfies Record<TaxQuestion, readonly string[]>;

export interface TaxAnswers {
  legal_form: (typeof TAX_ANSWER_OPTIONS.legal_form)[number];
  regime: (typeof TAX_ANSWER_OPTIONS.regime)[number];
  itbis: (typeof TAX_ANSWER_OPTIONS.itbis)[number];
}

export const TAX_CATEGORIES = ['individual_ordinary', 'company_ordinary', 'individual_rst', 'company_rst'] as const;
export type TaxCategory = (typeof TAX_CATEGORIES)[number];

/** The rule row each category and each ITBIS election is read from. */
export const TAX_CATEGORY_ROW: Record<TaxCategory, string> = {
  individual_ordinary: 'individualOrdinary',
  company_ordinary: 'companyOrdinary',
  individual_rst: 'individualRst',
  company_rst: 'companyRst',
};
export const TAX_ITBIS_ROW = { yes: 'itbisRegistered', no: 'itbisNotRegistered' } as const;

/** FR-175: one step per question — the answer, and the rule row that answer was matched to (none if unresolved). */
export interface TaxStep {
  question: TaxQuestion;
  answer: string;
  ruleRow: string | null;
}

export type TaxDetermination =
  | { outcome: 'determined'; category: TaxCategory; itbisRegistered: boolean; steps: TaxStep[] }
  | { outcome: 'indeterminate'; unresolved: TaxQuestion; reason: 'unsure' | 'not_covered'; steps: TaxStep[] };

/**
 * Matches the answers to the rule set's rows. A row the rule set does not hold is never guessed: the
 * result is indeterminate, as it is for any answer of "unsure".
 */
export function determineTaxCategory(answers: TaxAnswers, rows: Record<string, unknown>): TaxDetermination {
  const has = (row: string) => typeof rows[row] === 'string';
  const category: TaxCategory | null =
    answers.legal_form === 'unsure' || answers.regime === 'unsure' ? null : (`${answers.legal_form}_${answers.regime}` as TaxCategory);
  const categoryRow = category && has(TAX_CATEGORY_ROW[category]) ? TAX_CATEGORY_ROW[category] : null;
  const itbisRow = answers.itbis !== 'unsure' && has(TAX_ITBIS_ROW[answers.itbis]) ? TAX_ITBIS_ROW[answers.itbis] : null;
  const steps: TaxStep[] = [
    { question: 'legal_form', answer: answers.legal_form, ruleRow: categoryRow },
    { question: 'regime', answer: answers.regime, ruleRow: categoryRow },
    { question: 'itbis', answer: answers.itbis, ruleRow: itbisRow },
  ];
  const unsure = TAX_QUESTIONS.find((q) => answers[q] === 'unsure');
  if (unsure) return { outcome: 'indeterminate', unresolved: unsure, reason: 'unsure', steps };
  if (!category || !categoryRow) return { outcome: 'indeterminate', unresolved: 'regime', reason: 'not_covered', steps };
  if (!itbisRow) return { outcome: 'indeterminate', unresolved: 'itbis', reason: 'not_covered', steps };
  return { outcome: 'determined', category, itbisRegistered: answers.itbis === 'yes', steps };
}
