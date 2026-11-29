import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ReadAllButton } from '@/components/ReadAllButton';
import { format, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import type { Notification } from '@/lib/notifications';
import { apiGet, getCurrentSession } from '@/lib/session.server';

/**
 * US-083 / FR-170: every notification, across every space, newest first — each saying what changed and
 * what it asks, and opening onto the thing itself.
 */
export default async function NoticesPage({ searchParams }: { searchParams: Promise<{ resumen?: string }> }) {
  const session = await getCurrentSession();
  if (!session) redirect('/entrar');
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.notifications;
  // US-084: `?resumen=YYYY-MM-DD` is what one week's digest carried.
  const { resumen } = await searchParams;
  const week = resumen && /^\d{4}-\d{2}-\d{2}$/.test(resumen) ? resumen : null;
  const res = await apiGet<{ notifications: Notification[]; unread: number }>(week ? `/v1/me/notifications?digest=${week}` : '/v1/me/notifications');
  const list = res.ok ? res.data.notifications : [];
  const tag = locale === 'es' ? 'es-DO' : locale;
  const day = (iso: string) => new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${iso.slice(0, 10)}T00:00:00Z`));
  const moment = (iso: string) => new Intl.DateTimeFormat(tag, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Santo_Domingo' }).format(new Date(iso));
  const spaceLabel = (n: Notification) => (!n.space ? '' : n.space.kind === 'personal' ? m.spaceKinds.personal : `${m.spaceKinds[n.space.kind]} · ${n.space.name ?? ''}`);
  const what = (n: Notification): { changed: string; asks: string } => {
    const d = n.details;
    const amount = d.amountMinor ? formatMinor(d.amountMinor, d.currency ?? 'DOP', locale) : '';
    // A digest has no date of its own.
    const when = !d.date ? '' : d.when === 'late' ? t.when.late : d.when === 'today' ? t.when.today : format(t.when.soon, { date: day(d.date ?? '') });
    switch (n.kind) {
      case 'obligation_due':
        return { changed: format(t.kinds.obligation_due.changed, { label: d.label ?? '', amount, when }), asks: t.kinds.obligation_due.asks };
      case 'promise_due':
        return { changed: format(t.kinds.promise_due.changed, { label: d.label ?? '', amount, when }), asks: t.kinds.promise_due.asks };
      case 'document_expiring':
        return { changed: format(t.kinds.document_expiring.changed, { label: d.label ?? '', target: d.target ?? '', when }), asks: t.kinds.document_expiring.asks };
      case 'trial_ending':
        return { changed: format(t.kinds.trial_ending.changed, { plan: m.plans.names[(d.plan ?? 'personal') as keyof typeof m.plans.names], date: day(d.date ?? '') }), asks: t.kinds.trial_ending.asks };
      case 'charge_failed':
        return { changed: format(t.kinds.charge_failed.changed, { amount }), asks: t.kinds.charge_failed.asks };
      case 'member_joined':
        return { changed: format(t.kinds.member_joined.changed, { email: d.email ?? '' }), asks: t.kinds.member_joined.asks };
      case 'policy_renewing':
        return { changed: format(t.kinds.policy_renewing.changed, { label: d.label ?? '', when }), asks: t.kinds.policy_renewing.asks };
      case 'review_raised':
        return { changed: format(t.kinds.review_raised.changed, { email: d.email ?? '', label: d.label ?? '' }), asks: t.kinds.review_raised.asks };
      case 'rule_defect':
      case 'rule_corrected': {
        const domain = m.figures.domains[(d.domain ?? 'itbis') as keyof typeof m.figures.domains] ?? d.domain ?? '';
        return { changed: format(t.kinds[n.kind].changed, { domain, n: d.count ?? '0' }), asks: t.kinds[n.kind].asks };
      }
      case 'digest':
        return { changed: format(t.kinds.digest.changed, { n: d.count ?? '0' }), asks: t.kinds.digest.asks };
    }
  };

  return (
    <div className="dash">
      <div className="page-head">
        <Link href={week ? '/avisos' : '/inicio'} className="back-link">
          {week ? t.digest.back : t.back}
        </Link>
        <h1>{week ? format(t.digest.title, { date: day(week) }) : t.title}</h1>
        <p className="hint-text">{week ? t.digest.lead : t.lead}</p>
        <p>
          <Link href="/ajustes#avisos-espacios">{t.choose}</Link>
        </p>
      </div>
      <section className="card wide-card" aria-labelledby="notices-title">
        {week ? (
          <h2 id="notices-title" className="visually-hidden">
            {format(t.digest.title, { date: day(week) })}
          </h2>
        ) : (
          <div className="card-head">
            <h2 id="notices-title">{res.ok && res.data.unread > 0 ? format(t.unread, { n: String(res.data.unread) }) : t.allRead}</h2>
            {res.ok && res.data.unread > 0 && <ReadAllButton label={t.readAll} />}
          </div>
        )}
        {list.length === 0 ? (
          <p className="hint-text">{t.empty}</p>
        ) : (
          <ul className="entries">
            {list.map((n) => {
              const w = what(n);
              return (
                <li key={n.id} className={`entry-row notice-row ${n.read || n.delivery === 'digest' ? 'is-read' : 'is-unread'}`}>
                  <a href={`/avisos/abrir/${n.id}`} className="entry-main notice-link">
                    <span className="person-name">{w.changed}</span>
                    <span className="hint-text">{w.asks}</span>
                    <span className="hint-text">
                      {[spaceLabel(n), moment(n.createdAt), !week && n.delivery === 'digest' ? t.held : ''].filter(Boolean).join(' · ')}
                    </span>
                  </a>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
