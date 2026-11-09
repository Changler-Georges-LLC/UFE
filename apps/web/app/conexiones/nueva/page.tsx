import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ConsentForm } from '@/components/ConsentForm';
import type { Provider } from '@/lib/connections';
import { format, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

/** US-104 / FR-229: the consent screen — nothing is connected until this has been read and agreed to. */
export default async function NewConnectionPage({ searchParams }: { searchParams: Promise<{ proveedor?: string }> }) {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.connections;
  const { proveedor } = await searchParams;
  const [detail, providers] = await Promise.all([apiGet<{ space: Omit<SpaceSummary, 'isActive'> }>(`/v1/spaces/${spaceId}`), apiGet<{ providers: Provider[] }>('/v1/connections/providers')]);
  const provider = providers.ok ? providers.data.providers.find((p) => p.key === proveedor) : undefined;
  if (!detail.ok || !provider) redirect('/conexiones');
  const space = detail.data.space;
  const spaceLabel = space.kind === 'personal' ? m.spaceKinds.personal : `${m.spaceKinds[space.kind]} · ${space.name ?? ''}`;

  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/conexiones" className="back-link">
          {t.consent.back}
        </Link>
        <h1>{format(t.consent.title, { provider: provider.name })}</h1>
        <p className="hint-text">{t.consent.lead}</p>
      </div>
      {space.role === 'owner' || space.role === 'administrator' ? (
        <ConsentForm spaceId={space.id} spaceLabel={spaceLabel} provider={provider} locale={locale} t={t} roles={m.members.roles} />
      ) : (
        <section className="card">
          <p className="hint-text">{t.onlyManagers}</p>
        </section>
      )}
    </div>
  );
}
