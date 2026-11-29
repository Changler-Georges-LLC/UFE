import type { FeedbackCategory } from '@ufe/shared';

export { FEEDBACK_CATEGORIES, FEEDBACK_MAX_LENGTH } from '@ufe/shared';
export type { FeedbackCategory };

export interface FeedbackView {
  id: string;
  category: FeedbackCategory;
  message: string;
  page: string | null;
  contactAllowed: boolean;
  createdAt: string;
}
