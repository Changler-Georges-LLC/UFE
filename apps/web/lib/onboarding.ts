/** US-059 / FR-119, FR-120: where a person is in onboarding, as the API keeps it. */
export const ONBOARDING_PATHS = ['personal', 'household', 'business'] as const;
export type OnboardingPath = (typeof ONBOARDING_PATHS)[number];
export const ONBOARDING_STEPS = ['path', 'money', 'income', 'commitments', 'done'] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

export interface OnboardingView {
  status: 'not_started' | 'in_progress' | 'completed' | 'dismissed';
  path: OnboardingPath | null;
  spaceId: string | null;
  step: Exclude<OnboardingStep, 'path'> | null;
  stepNumber: number;
  steps: OnboardingStep[];
  fresh: boolean;
}

/** The step after this one, and the one before; null at either end. */
export function neighbours(step: Exclude<OnboardingStep, 'path'>): { next: OnboardingStep | null; back: OnboardingStep | null } {
  const i = ONBOARDING_STEPS.indexOf(step);
  return { next: ONBOARDING_STEPS[i + 1] ?? null, back: i > 1 ? ONBOARDING_STEPS[i - 1]! : null };
}
