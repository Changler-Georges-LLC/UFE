import type { Metadata, Viewport } from 'next';
import { Bricolage_Grotesque, Inter } from 'next/font/google';
import Link from 'next/link';
import { CaptureButton } from '@/components/CaptureButton';
import { NativeFiles } from '@/components/NativeFiles';
import { PlanBanner } from '@/components/PlanBanner';
import type { SpacePlan } from '@/lib/plans';
import type { ReactNode } from 'react';
import { LanguageSwitcher } from '@/components/LanguageSwitcher';
import { LogoMark } from '@/components/Logo';
import { SpaceIcon } from '@/components/SpaceIcon';
import { format } from '@/lib/i18n';
import { getMessages } from '@/lib/locale.server';
import { apiGet, getCurrentSession, getSpaces } from '@/lib/session.server';
import './globals.css';

const inter = Inter({ subsets: ['latin'], variable: '--font-inter', display: 'swap' });
const bricolage = Bricolage_Grotesque({
  subsets: ['latin'],
  weight: ['500', '700', '800'],
  variable: '--font-bricolage',
  display: 'swap',
});

export async function generateMetadata(): Promise<Metadata> {
  const { m } = await getMessages();
  return {
    title: m.meta.title,
    description: m.meta.description,
    applicationName: 'UFE',
    icons: { icon: '/icon.svg', apple: '/icon.svg' },
    appleWebApp: { capable: true, title: 'UFE', statusBarStyle: 'default' },
  };
}

export const viewport: Viewport = {
  themeColor: '#0E1A2B',
  width: 'device-width',
  initialScale: 1,
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const { locale, m } = await getMessages();
  // FR-006: the active space is shown in the navigation on every screen.
  const session = await getCurrentSession();
  const active = session ? (await getSpaces()).find((s) => s.isActive) : undefined;
  // US-074: the active space's plan, for the trial line and the preview notice.
  const planRes = active ? await apiGet<{ plan: SpacePlan }>(`/v1/spaces/${active.id}/plan`) : null;
  // US-083: what is waiting in the notification centre, on every screen.
  const unreadRes = session ? await apiGet<{ unread: number }>('/v1/me/notifications/unread') : null;
  const unread = unreadRes?.ok ? unreadRes.data.unread : 0;
  return (
    <html lang={locale === 'es' ? 'es-DO' : locale} className={`${inter.variable} ${bricolage.variable}`}>
      <body>
        <div className="shell">
          <header className="topbar">
            <Link href="/" className="brand" aria-label="UFE">
              <LogoMark />
              UFE
            </Link>
            {session && (
              <nav className="topbar-links" aria-label={m.nav.label}>
                <Link href="/avisos" className={unread > 0 ? 'has-unread' : undefined}>
                  {unread > 0 ? format(m.notifications.linkCount, { n: String(unread) }) : m.notifications.link}
                </Link>
                <Link href="/menu">{m.settings.menu}</Link>
                <Link href="/ajustes">{m.settings.settings}</Link>
              </nav>
            )}
            {active && (
              <Link href="/inicio" className="active-space" aria-label={`${m.switcher.activeLabel}: ${active.name ?? m.spaceKinds[active.kind]}`}>
                <SpaceIcon kind={active.kind} />
                {active.kind === 'personal' ? m.spaceKinds.personal : active.name}
              </Link>
            )}
          </header>
          <main className="main">
            {planRes?.ok && <PlanBanner plan={planRes.data.plan} m={m.plans} />}
            {children}
          </main>
          {session && <CaptureButton label={m.capture.fab} title={m.capture.link} />}
          {session && <NativeFiles tooLarge={m.desktop.tooLarge} />}
          <footer className="footer">
            {/* FR-133: the promise is a link to the thing itself — once signed in, one click from anywhere. */}
            {session ? <Link href="/exportar">{m.home.promise}</Link> : <span>{m.home.promise}</span>}
            <LanguageSwitcher current={locale} label={m.language.label} />
          </footer>
        </div>
      </body>
    </html>
  );
}
