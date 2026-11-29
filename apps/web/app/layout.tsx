import type { Metadata, Viewport } from 'next';
import { Inter, Plus_Jakarta_Sans } from 'next/font/google';
import Link from 'next/link';
import { CaptureButton } from '@/components/CaptureButton';
import { NativeFiles } from '@/components/NativeFiles';
import { PlanBanner } from '@/components/PlanBanner';
import type { SpacePlan } from '@/lib/plans';
import type { ReactNode } from 'react';
import { LanguageSwitcher } from '@/components/LanguageSwitcher';
import { LogoMark } from '@/components/Logo';
import { SideNav } from '@/components/SideNav';
import { FeedbackLink } from '@/components/FeedbackLink';
import { SpaceIcon } from '@/components/SpaceIcon';
import { format } from '@/lib/i18n';
import { getMessages } from '@/lib/locale.server';
import { apiGet, getCurrentSession, getSpaces } from '@/lib/session.server';
import './globals.css';

const inter = Inter({ subsets: ['latin'], variable: '--font-inter', display: 'swap' });
const jakarta = Plus_Jakarta_Sans({
  subsets: ['latin'],
  weight: ['600', '700', '800'],
  variable: '--font-jakarta',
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
  themeColor: '#0B3D36',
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
    <html lang={locale === 'es' ? 'es-DO' : locale} className={`${inter.variable} ${jakarta.variable}`}>
      <body>
        {session ? (
          <div className="app-shell">
            <SideNav
              label={m.nav.label}
              main={[
                { href: '/inicio', label: m.shell.home, icon: 'home' },
                { href: '/libro', label: m.nav.items.ledger, icon: 'ledger' },
                { href: '/compromisos', label: m.nav.items.obligations, icon: 'obligations' },
                { href: '/metas', label: m.nav.items.goals, icon: 'goals' },
                { href: '/mi-situacion', label: m.nav.items.position, icon: 'position' },
                { href: '/documentos', label: m.nav.items.documents, icon: 'documents' },
                { href: '/asistente', label: m.nav.items.assistant, icon: 'assistant' },
              ]}
              foot={[
                { href: '/menu', label: m.nav.label, icon: 'all' },
                { href: '/ajustes', label: m.nav.items.settings, icon: 'settings' },
              ]}
            />
            <div className="app-main">
              <header className="app-topbar">
                {active && (
                  <Link href="/inicio" className="space-chip" aria-label={`${m.switcher.activeLabel}: ${active.name ?? m.spaceKinds[active.kind]}`}>
                    <SpaceIcon kind={active.kind} />
                    <span className="space-chip-text">
                      <span className="space-chip-label">{m.shell.space}</span>
                      <span className="space-chip-name">{active.kind === 'personal' ? m.spaceKinds.personal : active.name}</span>
                    </span>
                  </Link>
                )}
                <div className="app-topbar-actions">
                  <Link href="/avisos" className={`icon-link${unread > 0 ? ' has-unread' : ''}`} aria-label={unread > 0 ? format(m.notifications.linkCount, { n: String(unread) }) : m.notifications.link}>
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
                      <path d="M10.3 21a1.9 1.9 0 0 0 3.4 0" />
                    </svg>
                  </Link>
                  <Link href="/capturar" className="btn btn-primary topbar-capture">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true">
                      <path d="M12 5v14M5 12h14" />
                    </svg>
                    {m.capture.link}
                  </Link>
                </div>
              </header>
              <main className="main">
                {planRes?.ok && <PlanBanner plan={planRes.data.plan} m={m.plans} />}
                {children}
              </main>
              <CaptureButton label={m.capture.fab} title={m.capture.link} />
              <NativeFiles tooLarge={m.desktop.tooLarge} />
              <footer className="footer">
                {/* FR-133: the promise is a link to the thing itself — once signed in, one click from anywhere. */}
                <Link href="/exportar">{m.home.promise}</Link>
                <FeedbackLink label={m.shell.feedback} />
                <Link href="/ayuda">{m.nav.items.help}</Link>
                <LanguageSwitcher current={locale} label={m.language.label} />
              </footer>
            </div>
          </div>
        ) : (
          <div className="shell">
            <header className="topbar">
              <Link href="/" className="brand" aria-label="UFE">
                <LogoMark />
                UFE
              </Link>
            </header>
            <main className="main">{children}</main>
            <footer className="footer">
              <span>{m.home.promise}</span>
              <Link href="/ayuda">{m.nav.items.help}</Link>
              <Link href="/ayuda/glosario">{m.nav.items.glossary}</Link>
              <LanguageSwitcher current={locale} label={m.language.label} />
            </footer>
          </div>
        )}
      </body>
    </html>
  );
}
