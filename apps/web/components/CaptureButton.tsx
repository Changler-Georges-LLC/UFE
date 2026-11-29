'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

/** US-069 / FR-139: on a phone, recording a spend is one tap from every screen — except the one that does it. */
export function CaptureButton({ label, title }: { label: string; title: string }) {
  const path = usePathname();
  if (path === '/capturar' || path === '/comentarios' || path.startsWith('/cuenta') || path.startsWith('/espacio/eliminar')) return null;
  return (
    <Link href="/capturar" className="btn btn-primary capture-fab" aria-label={title}>
      {label}
    </Link>
  );
}
