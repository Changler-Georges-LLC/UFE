import { HttpStatus } from '@nestjs/common';
import { ITBIS_TREATMENTS, itbisOn, itbisRateBp, type ItbisTreatment } from '@ufe/shared';
import { z } from 'zod';
import { AppError } from '../common/errors';
import type { RulesService } from '../rules/rules.service';

/** A line's ITBIS treatment, as the document shows it; absent means none was given. */
export const ItbisField = z.enum(ITBIS_TREATMENTS).optional();

export interface ItbisLine {
  itbisTreatment: ItbisTreatment | null;
  itbisBp: number | null;
  itbisMinor: bigint;
}

/**
 * Quick win: the ITBIS on each line's net amount, at the rates of the ITBIS rule set in force on the
 * document's date (E21) — so a rate is never written into a sale or a bill by hand, and a rule set that
 * is past its review or contained refuses, as any calculation does. Lines with no rate never ask.
 */
export async function applyItbis<L extends { amountMinor: bigint }>(
  rules: RulesService,
  day: string,
  lines: readonly (L & { treatment?: ItbisTreatment })[],
): Promise<{ lines: (L & ItbisLine)[]; itbisMinor: bigint; ruleSetId: string | null }> {
  const rated = lines.some((l) => l.treatment === 'general' || l.treatment === 'reduced');
  const set = rated ? await rules.forCalculation('itbis', day) : null;
  const out = lines.map(({ treatment, ...l }) => {
    const bp = treatment && set ? itbisRateBp(treatment, set.values) : null;
    return { ...(l as unknown as L), itbisTreatment: treatment ?? null, itbisBp: bp, itbisMinor: itbisOn(l.amountMinor, bp) };
  });
  const itbisMinor = out.reduce((s, l) => s + l.itbisMinor, 0n);
  return { lines: out, itbisMinor, ruleSetId: itbisMinor > 0n ? set!.id : null };
}

export function itbisAccount(chart: readonly { id: string; templateKey: string | null }[], key: 'itbis_payable' | 'itbis_receivable'): string {
  const account = chart.find((a) => a.templateKey === key);
  if (!account) throw new AppError(HttpStatus.CONFLICT, 'itbis_account_missing', 'This business has no ITBIS account.', { key });
  return account.id;
}
