/**
 * Quick win: the Número de Comprobante Fiscal (NCF). A printed one is B + a 2-digit type + an 8-digit
 * sequence (B0100000123, 11 characters); an electronic one (e-CF) is E + a 2-digit type + a 10-digit
 * sequence (E310000000123, 13 characters). Only the format and the type are checked here: whether the
 * DGII authorised that number is asked of the DGII, not guessed.
 */
export const NCF_TYPES = {
  B: ['01', '02', '03', '04', '11', '12', '13', '14', '15', '16', '17'],
  E: ['31', '32', '33', '34', '41', '43', '44', '45', '46', '47'],
} as const;

/** What each type is, by its two digits (the e-CF types mirror the printed ones). */
export const NCF_TYPE_KINDS: Record<string, NcfKind> = {
  '01': 'fiscal_credit', '31': 'fiscal_credit',
  '02': 'consumer', '32': 'consumer',
  '03': 'debit_note', '33': 'debit_note',
  '04': 'credit_note', '34': 'credit_note',
  '11': 'purchases', '41': 'purchases',
  '12': 'single_income',
  '13': 'minor_expenses', '43': 'minor_expenses',
  '14': 'special_regime', '44': 'special_regime',
  '15': 'government', '45': 'government',
  '16': 'export', '46': 'export',
  '17': 'foreign_payments', '47': 'foreign_payments',
};
export const NCF_KINDS = ['fiscal_credit', 'consumer', 'debit_note', 'credit_note', 'purchases', 'single_income', 'minor_expenses', 'special_regime', 'government', 'export', 'foreign_payments'] as const;
export type NcfKind = (typeof NCF_KINDS)[number];

export interface Ncf {
  value: string;
  series: 'B' | 'E';
  type: string;
  kind: NcfKind;
  sequence: string;
}

export type NcfProblem = 'length' | 'characters' | 'type';

/**
 * Whether a document reference is meant as an NCF — it starts with B or E and a digit — and, if so, the
 * NCF or what is wrong with it. Any other reference (an internal number, "F-000001") is not an NCF: null.
 */
export function parseNcf(reference: string): { ncf: Ncf } | { problem: NcfProblem } | null {
  const value = reference.trim().toUpperCase();
  if (!/^[BE][0-9]/.test(value)) return null;
  const series = value[0] as 'B' | 'E';
  const want = series === 'B' ? 11 : 13;
  if (!/^[BE][0-9]+$/.test(value)) return { problem: 'characters' };
  if (value.length !== want) return { problem: 'length' };
  const type = value.slice(1, 3);
  if (!(NCF_TYPES[series] as readonly string[]).includes(type)) return { problem: 'type' };
  return { ncf: { value, series, type, kind: NCF_TYPE_KINDS[type]!, sequence: value.slice(3) } };
}

/**
 * Which kinds a document may carry. A sale is invoiced by the business: never a note (those correct an
 * invoice, a flow of their own) and never a type the buyer issues (purchases, minor expenses, foreign
 * payments). A supplier's bill: never a note either.
 */
export const NCF_KINDS_FOR: Record<'sale' | 'bill', readonly NcfKind[]> = {
  sale: ['fiscal_credit', 'consumer', 'single_income', 'special_regime', 'government', 'export'],
  bill: ['fiscal_credit', 'consumer', 'purchases', 'minor_expenses', 'special_regime', 'government', 'export', 'foreign_payments'],
};
