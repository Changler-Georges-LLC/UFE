import type { MetadataRoute } from 'next';
import { PUBLIC_PAGES, siteOrigin } from '@/lib/site.server';

/** The public pages, at the address the site is served from. */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const origin = await siteOrigin();
  return PUBLIC_PAGES.map((path) => ({
    url: `${origin}${path === '/' ? '' : path}`,
    changeFrequency: path === '/' || path.startsWith('/ayuda') ? 'weekly' : 'monthly',
    priority: path === '/' ? 1 : 0.6,
  }));
}
