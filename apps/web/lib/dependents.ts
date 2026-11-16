export type Relationship = 'child' | 'parent' | 'grandparent' | 'sibling' | 'other_relative' | 'other';
export const RELATIONSHIPS: Relationship[] = ['child', 'parent', 'grandparent', 'sibling', 'other_relative', 'other'];

/** US-037: a dependent and what they cost. */
export interface DependentView {
  id: string;
  name: string;
  relationship: Relationship;
  note: string | null;
  archived: boolean;
  categories: { id: string; monthMinor: string; last12Minor: string }[];
  monthMinor: string;
  last12Minor: string;
  averageMinor: string;
}

/** Categories a dependent may take: theirs already, or nobody's (a category is one dependent's at most). */
export function freeCategories<T extends { id: string }>(all: T[], dependents: DependentView[], keepFor?: string): T[] {
  const taken = new Set(dependents.filter((d) => d.id !== keepFor).flatMap((d) => d.categories.map((c) => c.id)));
  return all.filter((c) => !taken.has(c.id));
}
