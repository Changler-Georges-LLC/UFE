'use client';

import type { Locale } from '@ufe/shared';
import { format, type Messages } from '@/lib/i18n';
import { ITBIS_TREATMENTS, type ItbisRates, type ItbisTreatment, ratePercent } from '@/lib/itbis';

/**
 * Quick win: a line's ITBIS treatment. The rates are the rule set's; with none in force, the two rated
 * treatments are not offered and the line goes without.
 */
export function ItbisSelect({
  value,
  onChange,
  line,
  rates,
  locale,
  m,
}: {
  value: ItbisTreatment | '';
  onChange: (v: ItbisTreatment | '') => void;
  line: number;
  rates: ItbisRates | null;
  locale: Locale;
  m: Messages['itbis'];
}) {
  const offered = ITBIS_TREATMENTS.filter((t) => rates || (t !== 'general' && t !== 'reduced'));
  const label = (t: ItbisTreatment) =>
    t === 'general' ? format(m.options.general, { rate: ratePercent(rates!.generalBp, locale) }) : t === 'reduced' ? format(m.options.reduced, { rate: ratePercent(rates!.reducedBp, locale) }) : m.options[t];
  return (
    <select className="line-itbis" aria-label={format(m.lineLabel, { n: String(line) })} value={value} onChange={(e) => onChange(e.target.value as ItbisTreatment | '')}>
      <option value="">{m.options.none}</option>
      {offered.map((t) => (
        <option key={t} value={t}>
          {label(t)}
        </option>
      ))}
    </select>
  );
}
