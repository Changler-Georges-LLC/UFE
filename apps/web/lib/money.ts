import type { Locale } from '@ufe/shared';

/** ISO 4217 exponents for the currencies the product handles today. */
const EXPONENTS: Record<string, number> = { DOP: 2, USD: 2, EUR: 2 };

export function exponentOf(currency: string): number {
  return EXPONENTS[currency] ?? 2;
}

/** Spanish (DR) and English write 1,250.50; French writes 1 250,50. */
function decimalSeparator(locale: Locale): '.' | ',' {
  return locale === 'fr' ? ',' : '.';
}

/**
 * INV-13: turns what a person typed into integer minor units, as a string, without ever going
 * through a floating-point number. Returns null for anything that is not a positive amount with at
 * most the currency's number of decimals.
 */
export function parseAmountToMinor(input: string, locale: Locale, currency = 'DOP'): string | null {
  const decimal = decimalSeparator(locale);
  const thousands = decimal === '.' ? ',' : '.';
  const cleaned = input
    .replace(/RD\$|\$|DOP/gi, '')
    .replace(/[\s  ]/g, '')
    .split(thousands)
    .join('');
  const parts = cleaned.split(decimal);
  if (parts.length > 2) return null;
  const [whole = '', fraction = ''] = parts;
  if (!/^\d*$/.test(whole) || !/^\d*$/.test(fraction) || (whole === '' && fraction === '')) return null;
  const exponent = exponentOf(currency);
  if (fraction.length > exponent) return null;
  const minor = BigInt(whole || '0') * 10n ** BigInt(exponent) + BigInt(fraction.padEnd(exponent, '0') || '0');
  if (minor <= 0n || minor >= 10n ** 16n) return null;
  return minor.toString();
}

/** Formats integer minor units as money in the reader's language, again without floats. */
export function formatMinor(minor: string, currency: string, locale: Locale): string {
  const exponent = exponentOf(currency);
  const negative = minor.startsWith('-');
  const digits = (negative ? minor.slice(1) : minor).padStart(exponent + 1, '0');
  const decimalString = `${negative ? '-' : ''}${digits.slice(0, -exponent) || '0'}.${digits.slice(-exponent)}`;
  const intlLocale = locale === 'es' ? 'es-DO' : locale;
  // Intl.NumberFormat accepts an exact decimal string (ES2023), so no precision is lost.
  return new Intl.NumberFormat(intlLocale, {
    style: 'currency',
    currency,
    minimumFractionDigits: exponent,
    maximumFractionDigits: exponent,
  }).format(decimalString as unknown as number);
}

/** Minor units back into what a person would type — "80.00", or "80,00" in French — for a prefilled input. */
export function minorToInput(minor: string, locale: Locale, currency = 'DOP'): string {
  const exponent = exponentOf(currency);
  const digits = minor.replace('-', '').padStart(exponent + 1, '0');
  return `${digits.slice(0, -exponent)}${decimalSeparator(locale)}${digits.slice(-exponent)}`;
}
