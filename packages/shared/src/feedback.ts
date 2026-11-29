/** What a person is telling the team: something broke, an idea, a question, or something that works well. */
export const FEEDBACK_CATEGORIES = ['problem', 'idea', 'question', 'praise'] as const;
export type FeedbackCategory = (typeof FEEDBACK_CATEGORIES)[number];

/** How long a message may be, and how many one person may send in a day (a guard against floods, not a quota on opinions). */
export const FEEDBACK_MAX_LENGTH = 2000;
export const FEEDBACK_DAILY_LIMIT = 10;
