import type { RuleStanding, SourceConfidence, TaxCategory, TaxObligation, TaxQuestion } from '@ufe/shared';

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

/** E17 / US-088: one obligation on the tax calendar, with the rule that dates it. */
export interface CalendarEntry {
  obligation: TaxObligation;
  period: { kind: 'month' | 'year' | 'fiscal_year'; label: string; from: string; to: string };
  statutoryOn: string;
  dueOn: string;
  moved: { reason: 'holiday' | 'saturday' | 'sunday'; holiday: string | null; nextWorkingDay: string } | null;
  prepareBy: string;
  status: 'past' | 'upcoming';
  completion: { completedOn: string; note: string | null; reportedBy: 'user'; reportedAt: string } | null;
  profile: { id: string; category: TaxCategory; effectiveFrom: string };
  rule: {
    id: string;
    version: number;
    title: string;
    effectiveFrom: string;
    effectiveTo: string | null;
    standing: RuleStanding;
    signed: boolean;
    row: string;
    value: unknown;
    sources: { fact: string; authority: string; documentRef: string; url: string | null; confidence: SourceConfidence }[];
  };
}

export interface TaxCalendar {
  year: number;
  readiness: TaxReadiness;
  entries: CalendarEntry[];
  withoutProfile: string[];
  notCovered: { period: string; category: TaxCategory }[];
  withoutRules: string[];
}

export interface EstimateBaseItem {
  kind: 'sale' | 'bill';
  id: string;
  reference: string | null;
  date: string;
  entryId: string;
  netMinor: string;
  itbisMinor: string;
}

export interface EstimateBaseLine {
  rate: 'general' | 'reduced';
  rateBp: number;
  netMinor: string;
  itbisMinor: string;
  documents: number;
  items: EstimateBaseItem[];
}

export interface EstimateRuleRef {
  id: string;
  version: number;
  title: string;
  standing: RuleStanding;
  signed: boolean;
}

/** E17 / US-089: an IT-1 estimate in six parts — always an estimate, never a payable or a filing. */
export interface ItbisEstimate {
  kind: 'estimate';
  obligation: 'it1';
  period: string;
  base: { charged: EstimateBaseLine[]; paid: EstimateBaseLine[]; sales: number; bills: number };
  rate: { generalBp: number; reducedBp: number; ruleSet: EstimateRuleRef };
  result: { chargedMinor: string; paidMinor: string; differenceMinor: string; direction: 'to_declare' | 'in_favour' | 'nil'; complete: boolean };
  confidence: {
    level: 'high' | 'medium' | 'low';
    reasons: (
      | { code: 'unreconciled'; accounts: { id: string; name: string | null; templateKey: string | null }[] }
      | { code: 'bills_without_document'; count: number }
      | { code: 'imported_entries'; count: number }
    )[];
  };
  nextAction: { code: 'reconcile' | 'attach_documents' | 'review_imports' | 'file'; dueOn: string | null };
  basis: { profile: { id: string; category: TaxCategory; taxId: string; effectiveFrom: string }; itbis: EstimateRuleRef; deadlines: EstimateRuleRef | null };
  change: {
    previousPeriod: string;
    base: { chargedNetDeltaMinor: string; paidNetDeltaMinor: string };
    rate: { changed: boolean; previous: { version: number; generalBp: number; reducedBp: number } };
    result: { previousDifferenceMinor: string; deltaMinor: string };
    cause: 'activity' | 'rule' | 'activity_and_rule' | 'none';
  } | null;
}

export interface EvidenceItem {
  kind: 'supplier_bill';
  id: string;
  supplier: string;
  reference: string | null;
  date: string;
  itbisMinor: string;
  files: string[];
}

/** E18 / US-091: a declaration draft — never a filing, never submitted. */
export interface DeclarationDraftView {
  id: string;
  kind: 'draft';
  notAFiling: true;
  obligation: 'it1';
  period: string;
  estimate: ItbisEstimate;
  evidence: { attached: EvidenceItem[]; missing: EvidenceItem[] };
  ruleSets: { domain: string; id: string; version: number; title: string; signed: boolean }[];
  createdAt: string;
}

export const TAX_CLAIM_STATES = ['preparing', 'submitted', 'in_review', 'resolved', 'rejected'] as const;
export type TaxClaimState = (typeof TAX_CLAIM_STATES)[number];

/** E18 / US-092: a balance-in-favour claim, as the taxpayer reported it — no ledger effect. */
export interface TaxClaimView {
  id: string;
  obligation: 'it1';
  period: string;
  amountMinor: string;
  draftId: string | null;
  state: TaxClaimState;
  next: TaxClaimState[];
  events: {
    id: string;
    kind: 'state' | 'document';
    state: TaxClaimState;
    reportedOn: string;
    note: string | null;
    reason: string | null;
    disputeRoute: string | null;
    document: { filename: string; contentType: string; sizeBytes: number } | null;
    reportedBy: 'user';
    createdAt: string;
  }[];
  createdAt: string;
}
