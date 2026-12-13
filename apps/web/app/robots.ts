import type { MetadataRoute } from 'next';
import { siteOrigin } from '@/lib/site.server';

/** Search engines may read the public pages; the API behind /v1 is not for them. */
export default async function robots(): Promise<MetadataRoute.Robots> {
  const origin = await siteOrigin();
  return {
    rules: [{ userAgent: '*', allow: '/', disallow: ['/v1/'] }],
    sitemap: `${origin}/sitemap.xml`,
  };
}
