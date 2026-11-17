/**
 * Dominican tax identifiers: an RNC has 9 digits, a cédula 11. Both end in a check digit, so most
 * typing mistakes — a wrong or swapped digit — can be caught without asking anyone. The algorithms
 * are the published ones (DGII for the RNC, Luhn for the JCE cédula).
 *
 * A failed check is a warning, not proof: some older numbers issued before the check digit was
 * enforced fail it and are still genuine. So UFE asks the person to confirm they copied it exactly,
 * and keeps it if they do.
 */
export type TaxIdKind = 'rnc' | 'cedula';

/** Digits only, with spaces and dashes dropped; null when it is not 9 or 11 digits. */
export function cleanTaxId(text: string): string | null {
  const digits = text.replace(/[\s-]/g, '');
  return /^([0-9]{9}|[0-9]{11})$/.test(digits) ? digits : null;
}

export function taxIdKind(id: string): TaxIdKind | null {
  return /^[0-9]{9}$/.test(id) ? 'rnc' : /^[0-9]{11}$/.test(id) ? 'cedula' : null;
}

/** RNC: the first eight digits weighted 7 9 8 6 5 4 3 2, summed mod 11, give the ninth. */
export function rncCheckDigit(first8: string): number {
  const weights = [7, 9, 8, 6, 5, 4, 3, 2];
  const sum = weights.reduce((s, w, i) => s + w * Number(first8[i]), 0) % 11;
  return ((10 - sum) % 9) + 1;
}

/** Cédula: the Luhn check over all eleven digits. */
export function luhnValid(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

/** Whether the check digit agrees. Null for something that is not an RNC or a cédula at all. */
export function taxIdCheckDigitOk(id: string): boolean | null {
  const kind = taxIdKind(id);
  if (kind === 'rnc') return rncCheckDigit(id.slice(0, 8)) === Number(id[8]);
  if (kind === 'cedula') return luhnValid(id);
  return null;
}

/** 131234567 → 1-31-23456-7; 00113918253 → 001-1391825-3: how each is printed on its document. */
export function formatTaxId(id: string): string {
  if (taxIdKind(id) === 'rnc') return `${id[0]}-${id.slice(1, 3)}-${id.slice(3, 8)}-${id[8]}`;
  if (taxIdKind(id) === 'cedula') return `${id.slice(0, 3)}-${id.slice(3, 10)}-${id[10]}`;
  return id;
}
