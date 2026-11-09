/** US-081: a published guide, as GET /v1/guidance gives it. */
export type GuidanceCategory = 'registration' | 'invoicing' | 'contributions' | 'complaints' | 'common_errors' | 'credit';
export type GuidanceAudience = 'individual' | 'household' | 'informal_business' | 'formal_business';

export interface Guidance {
  id: string;
  slug: string;
  version: number;
  category: GuidanceCategory;
  audiences: GuidanceAudience[];
  title: string;
  summary: string;
  institution: { name: string; url: string | null };
  documents: string[];
  steps: string[];
  limitations: string;
  sources: { title: string; url: string }[];
  reviewer: { name: string; role: string | null } | null;
  verifiedOn: string | null;
  reviewDue: string | null;
  stale: boolean;
}

export const GUIDANCE_CATEGORIES: GuidanceCategory[] = ['registration', 'invoicing', 'contributions', 'complaints', 'common_errors', 'credit'];
export const GUIDANCE_AUDIENCES: GuidanceAudience[] = ['individual', 'household', 'informal_business', 'formal_business'];
