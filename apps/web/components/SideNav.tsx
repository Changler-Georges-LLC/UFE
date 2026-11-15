'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { LogoMark } from '@/components/Logo';

export type SideNavItem = { href: string; label: string; icon: keyof typeof ICONS; badge?: string };

const path = (d: string) => <path d={d} />;

/** Stroke icons, one per destination; decorative — the label always sits beside them. */
const ICONS = {
  home: path('M4 11 12 4l8 7v9h-5v-6H9v6H4z'),
  ledger: path('M4 6h16M4 12h16M4 18h10'),
  obligations: (
    <>
      <rect x="3" y="5" width="18" height="16" rx="2" />
      {path('M3 10h18M8 3v4m8-4v4')}
    </>
  ),
  goals: (
    <>
      <circle cx="12" cy="12" r="8" />
      <circle cx="12" cy="12" r="4" />
    </>
  ),
  position: path('M4 20V10m6 10V4m6 16v-7m4 7H2'),
  documents: (
    <>
      {path('M7 3h7l5 5v13H7z')}
      {path('M14 3v5h5')}
    </>
  ),
  assistant: path('M12 3l1.8 4.6L18 9l-4.2 1.4L12 15l-1.8-4.6L6 9l4.2-1.4z'),
  all: (
    <>
      <rect x="4" y="4" width="6" height="6" rx="1.5" />
      <rect x="14" y="4" width="6" height="6" rx="1.5" />
      <rect x="4" y="14" width="6" height="6" rx="1.5" />
      <rect x="14" y="14" width="6" height="6" rx="1.5" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      {path('M12 2v3m0 14v3M4.9 4.9 7 7m10 10 2.1 2.1M2 12h3m14 0h3M4.9 19.1 7 17m10-10 2.1-2.1')}
    </>
  ),
} satisfies Record<string, ReactNode>;

function Icon({ name }: { name: keyof typeof ICONS }) {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {ICONS[name]}
    </svg>
  );
}

/**
 * The "Claridad" side navigation: a few places people go every day, the full list one step away
 * ("Todo UFE"), settings at the foot. On a phone it becomes a scrolling row under the brand.
 */
export function SideNav({ label, main, foot }: { label: string; main: SideNavItem[]; foot: SideNavItem[] }) {
  const current = usePathname();
  const isCurrent = (href: string) => current === href || (href !== '/' && current.startsWith(`${href}/`));
  const link = (i: SideNavItem) => (
    <li key={i.href}>
      <Link href={i.href} className="sidenav-link" aria-current={isCurrent(i.href) ? 'page' : undefined}>
        <Icon name={i.icon} />
        <span>{i.label}</span>
        {i.badge && <span className="sidenav-badge">{i.badge}</span>}
      </Link>
    </li>
  );
  return (
    <nav className="sidenav on-deep" aria-label={label}>
      <Link href="/inicio" className="sidenav-brand" aria-label="UFE">
        <LogoMark size={36} onDeep />
        <span>UFE</span>
      </Link>
      <ul className="sidenav-list">{main.map(link)}</ul>
      <ul className="sidenav-list sidenav-foot">{foot.map(link)}</ul>
    </nav>
  );
}
