import { HttpStatus } from '@nestjs/common';
import { taxIdCheckDigitOk, taxIdKind } from '@ufe/shared';
import { z } from 'zod';
import { AppError } from '../common/errors';

/** Digits only: an RNC has 9, a cédula 11; dashes and spaces are dropped. */
export const TaxId = z
  .string()
  .transform((v) => v.replace(/[\s-]/g, ''))
  .pipe(z.string().regex(/^([0-9]{9}|[0-9]{11})$/, 'An RNC has 9 digits; a cédula has 11.'));

/** The person saying the number is copied exactly from its document, though its check digit does not agree. */
export const TaxIdConfirmed = z.literal(true).optional();

/**
 * Quick win: an RNC or cédula whose check digit does not agree is most likely mistyped, so it is
 * refused — unless the person confirms they copied it exactly, since some genuine older numbers fail
 * the check. The confirmation itself is not stored; the view says whether the digit agrees.
 */
export function checkTaxId<T extends { taxId?: string | null; taxIdConfirmed?: true }>(input: T): Omit<T, 'taxIdConfirmed'> {
  const { taxIdConfirmed, ...rest } = input;
  if (rest.taxId && taxIdCheckDigitOk(rest.taxId) === false && !taxIdConfirmed) {
    throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'tax_id_check_digit', 'The check digit does not agree; the number is probably mistyped. Confirm it if it is copied exactly from the document.', {
      kind: taxIdKind(rest.taxId)!,
    });
  }
  return rest;
}
