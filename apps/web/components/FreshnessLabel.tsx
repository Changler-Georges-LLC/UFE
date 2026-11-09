import { freshnessOf } from '@ufe/shared';
import { format, type Messages } from '@/lib/i18n';

/** How long ago, in the reader's words: "hace 3 horas", "2 days ago". */
export function ageText(ageSeconds: number, locale: string): string {
  const rtf = new Intl.RelativeTimeFormat(locale === 'es' ? 'es-DO' : locale, { numeric: 'auto' });
  if (ageSeconds < 3600) return rtf.format(-Math.max(1, Math.round(ageSeconds / 60)), 'minute');
  if (ageSeconds < 48 * 3600) return rtf.format(-Math.round(ageSeconds / 3600), 'hour');
  return rtf.format(-Math.round(ageSeconds / 86_400), 'day');
}

/**
 * US-107 / FR-238, AC-23.1: a provider figure's label, decided here from its window — not trusted from
 * whoever passed it in. Inside the window it is verified by its provider; past it, it is stale, says its
 * age, and carries nothing of the verified treatment.
 */
export function FreshnessLabel({ fact, provider, now, locale, t }: { fact: { fetchedAt: string; freshUntil: string }; provider: string; now: Date; locale: string; t: Messages['connections']['balances'] }) {
  const { label, ageSeconds } = freshnessOf(fact, now);
  const age = format(t.readAgo, { age: ageText(ageSeconds, locale) });
  return label === 'verified' ? (
    <span className="tag tag-green figure-label" data-label="verified">
      {format(t.verified, { provider })} · {age}
    </span>
  ) : (
    <span className="tag tag-orange figure-label" data-label="stale" title={t.staleHint}>
      {t.stale} · {age}
    </span>
  );
}
