import { cookies } from 'next/headers';
import { safeHref } from '@/lib/notifications';
import { SESSION_COOKIE } from '@/lib/session.server';

const apiUrl = () => process.env.API_URL ?? 'http://localhost:4000';

/**
 * US-083 / AC-15.4: opening a notification — marked read, the session moved into its space, and the
 * person taken to the object it is about. Only ever to a page of this app.
 */
/**
 * A relative Location: the browser resolves it against the address it is actually on. Building an
 * absolute URL from the request would use the server's own bind address (0.0.0.0 in a container),
 * where the session cookie is not sent.
 */
const go = (path: string) => new Response(null, { status: 303, headers: { location: path, 'cache-control': 'no-store' } });

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) return go('/avisos');
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return go('/entrar');
  const res = await fetch(`${apiUrl()}/v1/me/notifications/${id}/open`, {
    method: 'POST',
    headers: { cookie: `${SESSION_COOKIE}=${token}` },
    cache: 'no-store',
  }).catch(() => null);
  if (!res?.ok) return go('/avisos');
  const { href } = (await res.json()) as { href: string };
  return go(safeHref(href));
}
