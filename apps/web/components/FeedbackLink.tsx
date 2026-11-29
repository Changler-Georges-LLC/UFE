'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

/** "Send feedback", from any screen, carrying the page the person is on. */
export function FeedbackLink({ label }: { label: string }) {
  const path = usePathname();
  const from = path && path !== '/comentarios' ? `?desde=${encodeURIComponent(path)}` : '';
  return <Link href={`/comentarios${from}`}>{label}</Link>;
}
