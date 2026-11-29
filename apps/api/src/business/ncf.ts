import { HttpStatus } from '@nestjs/common';
import { NCF_KINDS_FOR, type NcfKind, parseNcf } from '@ufe/shared';
import { AppError } from '../common/errors';

export interface NcfView {
  series: 'B' | 'E';
  type: string;
  kind: NcfKind;
}

/**
 * Quick win: a reference written as an NCF must be one — the right length and characters, a type the DGII
 * has, and a type this document may carry. It is kept in capitals. Any other reference passes as it is.
 */
export function checkNcf(reference: string, document: 'sale' | 'bill'): string {
  const parsed = parseNcf(reference);
  if (parsed === null) return reference;
  if ('problem' in parsed) {
    throw new AppError(HttpStatus.BAD_REQUEST, 'ncf_invalid', 'An NCF is B + type + 8 digits, or E + type + 10 digits, with a type the DGII has.', { problem: parsed.problem });
  }
  if (!NCF_KINDS_FOR[document].includes(parsed.ncf.kind)) {
    throw new AppError(HttpStatus.BAD_REQUEST, 'ncf_wrong_type', 'This type of comprobante does not go on this document.', { kind: parsed.ncf.kind, type: parsed.ncf.type });
  }
  return parsed.ncf.value;
}

/** What the reference is, when it is an NCF: the type said in words by the page. */
export function ncfOf(reference: string | null): NcfView | null {
  const parsed = reference ? parseNcf(reference) : null;
  return parsed && 'ncf' in parsed ? { series: parsed.ncf.series, type: parsed.ncf.type, kind: parsed.ncf.kind } : null;
}
