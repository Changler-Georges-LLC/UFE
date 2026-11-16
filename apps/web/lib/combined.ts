/** E30 / US-128: the household and the business together, as `GET /me/combined` returns it. */
export interface SideView {
  spaces: { spaceId: string; kind: 'personal' | 'household' | 'business'; name: string | null; assetsMinor: string; liabilitiesMinor: string; netMinor: string; unvalued: number }[];
  assetsMinor: string;
  liabilitiesMinor: string;
  netMinor: string;
}

export interface CombinedView {
  asOf: string;
  from: string;
  household: SideView;
  business: SideView;
  eliminations: { items: { linkId: string; description: string; householdSpaceId: string; businessSpaceId: string; householdMinor: string; businessMinor: string; eliminatedMinor: string; differenceMinor: string }[]; totalMinor: string };
  combined: { assetsMinor: string; liabilitiesMinor: string; netMinor: string };
  between: { businessSpaceId: string; name: string | null; drawnMinor: string; putInMinor: string }[];
  costToHouseholdMinor: string;
}

export const COMBINED_ERRORS = ['link_sides', 'link_exists', 'account_not_found', 'period_invalid', 'as_of_in_future', 'validation_failed', 'generic'] as const;
