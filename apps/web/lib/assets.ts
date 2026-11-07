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
  /** US-032: the day it stopped being owned; null while it is. */
  disposedOn: string | null;
  disposalNote: string | null;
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

export interface NetWorthAccount {
  id: string;
  code: string;
  templateKey: string | null;
  name: string | null;
  moneyKind: string | null;
  balanceMinor: string;
}

/** US-032: assets less liabilities at a date, and how much of it rests on a value. */
export interface NetWorthView {
  asOf: string;
  netWorthMinor: string;
  assetsMinor: string;
  liabilitiesMinor: string;
  accounts: { assets: NetWorthAccount[]; liabilities: NetWorthAccount[] };
  register: {
    assets: { id: string; description: string; category: AssetCategory; standing: AssetStanding; amountMinor: string | null; valuedOn: string | null; basis: ValuationBasis | null }[];
    totalMinor: string;
  };
  coverage: {
    withValue: number;
    total: number;
    valued: number;
    estimated: number;
    unvalued: number;
    level: 'complete' | 'partial';
    reasons: ('unvalued_assets' | 'supplier_bills_not_tracked')[];
  };
}

/** The date in `?fecha=`, when it is a real day not after today; otherwise today. */
export function asOfFromParam(raw: string | string[] | undefined, today: string): string {
  const value = typeof raw === 'string' ? raw : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`)) || value > today) return today;
  return value;
}
