import { headers } from 'next/headers';

/** The pages anyone may read before signing up: what search engines are pointed at. */
export const PUBLIC_PAGES = ['/', '/ayuda', '/ayuda/glosario', '/registro', '/entrar'] as const;

/**
 * The address this request reached the site on, so robots.txt and the sitemap name whatever domain UFE is
 * served from (the Vercel address today, the real domain after launch) without a setting to keep in step.
 */
export async function siteOrigin(): Promise<string> {
  const h = await headers();
  const host = h.get('x-forwarded-host') ?? h.get('host') ?? 'localhost:3000';
  const proto = h.get('x-forwarded-proto') ?? (host.startsWith('localhost') ? 'http' : 'https');
  return `${proto.split(',')[0]!.trim()}://${host.split(',')[0]!.trim()}`;
}
