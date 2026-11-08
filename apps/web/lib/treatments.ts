/**
 * US-082 / FR-168: four kinds of statement, four treatments — education, an estimate, professional
 * advice, an official filing. Each has its own label and its own look, and one statement carries exactly
 * one: the Treatment component takes one kind, and there is no way to give it two.
 */
export const TREATMENTS = ['education', 'estimate', 'advice', 'filing'] as const;
export type TreatmentKind = (typeof TREATMENTS)[number];

/** The class each treatment renders with — distinct, and none of them a payable amount's. */
export const TREATMENT_CLASS: Record<TreatmentKind, string> = {
  education: 'treatment treatment-education',
  estimate: 'treatment treatment-estimate',
  advice: 'treatment treatment-advice',
  filing: 'treatment treatment-filing',
};

/** Classes that mean "an amount you owe or that is due" — never on an estimate (AC-15.3). */
export const PAYABLE_CLASSES = ['entry-amount', 'budget-over', 'net-worth-figure', 'available-figure'] as const;
