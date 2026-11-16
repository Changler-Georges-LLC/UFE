import type { ConsentNotice } from '@/lib/connections';
import { format, type Messages } from '@/lib/i18n';

/**
 * US-104 / FR-229: the six statements of a consent notice — who asks, what is read, how often, what is
 * kept, who sees it, how to stop — each under its own heading. Shown before a first consent and again
 * when a changed notice needs agreeing to (US-105).
 */
export function ConsentNoticeView({ notice, spaceLabel, locale, t, roles }: { notice: ConsentNotice; spaceLabel: string; locale: string; t: Messages['connections']; roles: Record<string, string> }) {
  const c = t.consent;
  const tag = locale === 'es' ? 'es-DO' : locale;
  const day = (iso: string) => new Intl.DateTimeFormat(tag, { dateStyle: 'long', timeZone: 'America/Santo_Domingo' }).format(new Date(iso));
  return (
    <>
      <h3>{c.who}</h3>
      <p>{format(c.whoText, { space: spaceLabel, provider: notice.provider.name })}</p>
      {notice.provider.testMode && <p className="hint-text">{notice.provider.kind === 'payments' ? c.testModePaymentsText : c.testModeText}</p>}
      <h3>{c.what}</h3>
      <p>{c.holder[notice.holder]}</p>
      <ul>
        {notice.scopes.map((s) => (
          <li key={s}>{t.scopes[s].reads}</li>
        ))}
      </ul>
      <h3>{c.how}</h3>
      <p>{format(c.daily, { date: day(notice.expiresAt) })}</p>
      <h3>{c.stored}</h3>
      <ul>
        {notice.scopes.map((s) => (
          <li key={s}>{t.scopes[s].stores}</li>
        ))}
      </ul>
      <p className="hint-text">{format(c.storedAfter, { space: spaceLabel, provider: notice.provider.name })}</p>
      <h3>{c.sees}</h3>
      <p className="hint-text">{c.seesLead}</p>
      <ul>
        {notice.viewers.map((v) => (
          <li key={v.email}>
            {v.email} · {roles[v.role] ?? v.role}
          </li>
        ))}
      </ul>
      <h3>{c.stop}</h3>
      <p>{format(c.stopText, { date: day(notice.expiresAt) })}</p>
      <p className="hint-text">{format(c.version, { version: notice.version })}</p>
    </>
  );
}
