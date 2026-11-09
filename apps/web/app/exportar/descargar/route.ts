import { cookies } from 'next/headers';
import { CSV_ENTITIES } from '@/lib/export';
import { MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { getCurrentSession, SESSION_COOKIE } from '@/lib/session.server';

const apiUrl = () => process.env.API_URL ?? 'http://localhost:4000';
const ENTITIES = new Set<string>(CSV_ENTITIES);

/**
 * US-065: GET /exportar/descargar?espacio=<id|todos>[&csv=<entity>] — the export in the reader's own
 * words for account names, handed over as a download.
 */
export async function GET(request: Request) {
  const session = await getCurrentSession();
  if (!session) return new Response('Unauthorized', { status: 401 });
  const url = new URL(request.url);
  const space = url.searchParams.get('espacio') ?? '';
  const entity = url.searchParams.get('csv');
  if (space !== 'todos' && !/^[0-9a-f-]{36}$/.test(space)) return new Response('Bad request', { status: 400 });
  if (entity !== null && (space === 'todos' || !ENTITIES.has(entity))) return new Response('Bad request', { status: 400 });
  const path = space === 'todos' ? '/v1/export' : entity ? `/v1/spaces/${space}/export/${entity}` : `/v1/spaces/${space}/export`;
  const m = MESSAGES[await getLocale()];
  const token = (await cookies()).get(SESSION_COOKIE)?.value ?? '';
  const res = await fetch(`${apiUrl()}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: `${SESSION_COOKIE}=${token}` },
    body: JSON.stringify({ names: m.accountNames }),
    cache: 'no-store',
  }).catch(() => null);
  if (!res?.ok) return new Response(res ? await res.text() : 'Unavailable', { status: res?.status ?? 502, headers: { 'content-type': 'application/json' } });
  return new Response(res.body, {
    headers: {
      'content-type': res.headers.get('content-type') ?? 'application/octet-stream',
      'content-disposition': res.headers.get('content-disposition') ?? 'attachment',
      'cache-control': 'no-store',
    },
  });
}
