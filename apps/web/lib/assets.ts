import type { Locale } from '@ufe/shared';
import { parseAmountToMinor } from '@/lib/money';

export type AssetCategory = 'real_estate' | 'vehicle' | 'equipment' | 'electronics' | 'furniture' | 'jewelry' | 'other';
export type ValuationBasis = 'estimate' | 'purchase_document' | 'appraisal';
export type AssetStanding = 'valued' | 'estimated' | 'unvalued';

export const ASSET_CATEGORIES: AssetCategory[] = ['real_estate', 'vehicle', 'equipment', 'electronics', 'furniture', 'jewelry', 'other'];
export const VALUATION_BASES: ValuationBasis[] = ['estimate', 'purchase_document', 'appraisal'];

export interface ValuationView {
  id: string;
  valuedOn: string;
  amountMinor: string;
  basis: ValuationBasis;
  note: string | null;
  evidence: { documentId: string; filename: string; contentType: string }[];
  createdAt: string;
}

export interface AssetView {
  id: string;
  description: string;
  category: AssetCategory;
  acquiredOn: string;
  costMinor: string | null;
  note: string | null;
  standing: AssetStanding;
  /** Null when the asset has never been valued — shown as unvalued, never as zero (FR-067). */
  current: ValuationView | null;
  valuations: ValuationView[];
  createdAt: string;
}

export interface AssetRegister {
  assets: AssetView[];
  counts: Record<AssetStanding, number> & { total: number };
}

/** The tag colour for each standing: a documented value reads calm, an unvalued one asks for attention. */
export const STANDING_TAG: Record<AssetStanding, string> = { valued: 'tag-blue', estimated: '', unvalued: 'tag-orange' };

/**
 * A typed valuation in minor units. Unlike a payment, zero is a real answer here — worthless, said
 * so — so "0" or "0.00" parses; anything else follows the usual money rules.
 */
export function parseValuationToMinor(input: string, locale: Locale, currency = 'DOP'): string | null {
  if (/^\s*(RD\$|\$)?\s*0+([.,]0+)?\s*$/i.test(input)) return '0';
  return parseAmountToMinor(input, locale, currency);
}
