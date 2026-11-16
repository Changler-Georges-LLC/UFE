/**
 * FR-024 / E27 US-120: currencies an account may be held in besides the space's own. Every one here
 * uses two decimals, like DOP, so a converted amount is a plain integer product.
 */
export const SUPPORTED_CURRENCIES = ['DOP', 'USD', 'EUR'] as const;
export type SupportedCurrency = (typeof SUPPORTED_CURRENCIES)[number];

/** A rate is written as a decimal with up to six places — "60.4512" pesos per dollar. Never a float. */
export const RATE_PATTERN = /^(0|[1-9][0-9]{0,6})(\.[0-9]{1,6})?$/;
const RATE_SCALE = 1_000_000n;

/** The rate in millionths, or null when it is not a positive rate. */
export function parseRate(rate: string): bigint | null {
  if (!RATE_PATTERN.test(rate)) return null;
  const [whole, frac = ''] = rate.split('.');
  const scaled = BigInt(whole!) * RATE_SCALE + BigInt(frac.padEnd(6, '0'));
  return scaled > 0n ? scaled : null;
}

/** A foreign amount in the functional currency at a rate, rounded half away from zero to the centavo. */
export function convertMinor(foreignMinor: bigint, rate: string): bigint {
  const scaled = parseRate(rate);
  if (scaled === null) throw new Error(`not a rate: ${rate}`);
  const product = foreignMinor * scaled;
  const half = RATE_SCALE / 2n;
  return product >= 0n ? (product + half) / RATE_SCALE : -((-product + half) / RATE_SCALE);
}

/** FR-278: what can be revalued — money held or owed in a currency, never stock, assets, equity or results. */
export const MONETARY_TEMPLATE_KEYS = ['receivables', 'payables', 'loans'] as const;
