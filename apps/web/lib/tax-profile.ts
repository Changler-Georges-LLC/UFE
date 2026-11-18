import type { RuleStanding, SourceConfidence, TaxCategory, TaxQuestion } from '@ufe/shared';

export { TAX_ANSWER_OPTIONS, TAX_QUESTIONS } from '@ufe/shared';

export interface TaxStepView {
  question: TaxQuestion;
  answer: string;
  rule: { row: string; value: unknown; sources: { fact: string; authority: string; documentRef: string; url: string | null; confidence: SourceConfidence }[] } | null;
}

/** E16 / FR-175: a questionnaire's result with every answer and the rule row behind it. */
export interface TaxDeterminationView {
  id: string;
  ruleSet: { id: string; version: number; title: string; standing: RuleStanding; signed: boolean };
  outcome: 'determined' | 'indeterminate';
  category: TaxCategory | null;
  itbisRegistered: boolean | null;
  unresolved: { question: TaxQuestion; reason: 'unsure' | 'not_covered' } | null;
  steps: TaxStepView[];
  revises: { id: string; question: TaxQuestion; previousAnswer: string } | null;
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
  fieldSources: Record<string, 'stated' | 'confirmed'>;
  confirmedAt: string;
}

/** E16 / US-086: whether a calculation that depends on the profile may run today. */
export type TaxReadiness =
  | { status: 'ready'; profileId: string }
  | { status: 'unconfirmed' }
  | { status: 'indeterminate'; question: TaxQuestion; reason: 'unsure' | 'not_covered' };

export interface TaxProfileSummary {
  readiness: TaxReadiness;
  current: TaxProfileView | null;
  history: TaxProfileView[];
  latest: TaxDeterminationView | null;
}
