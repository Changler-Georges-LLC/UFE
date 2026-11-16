'use client';

import type { ReactNode } from 'react';
import { desktop, filenameOf, saveFile } from '@/lib/native';

/**
 * US-071 / FR-142: a download that, in the desktop shell, opens a save dialog — and in a browser is the
 * ordinary link it always was (AC-13.2: the web behaviour is the fallback, not a lesser copy).
 */
export function DownloadLink({ href, fallbackName, className, children }: { href: string; fallbackName: string; className?: string; children: ReactNode }) {
  async function onClick(e: React.MouseEvent<HTMLAnchorElement>) {
    if (!desktop()) return;
    e.preventDefault();
    const res = await fetch(href, { credentials: 'same-origin' }).catch(() => null);
    if (!res?.ok) return;
    await saveFile(filenameOf(res.headers.get('content-disposition'), fallbackName), await res.blob());
  }
  return (
    <a className={className} href={href} download onClick={onClick}>
      {children}
    </a>
  );
}
