import { cookies } from 'next/headers';
import { MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { getCurrentSession, SESSION_COOKIE } from '@/lib/session.server';

const apiUrl = () => process.env.API_URL ?? 'http://localhost:4000';

/**
 * US-063: GET /evidencia/descargar?desde=&hasta= — asks the API for the package in the reader's own
 * words (account names, headings) and hands the ZIP over as a download.
 */
export async function GET(request: Request) {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) return new Response('Unauthorized', { status: 401 });
  const url = new URL(request.url);
  const from = url.searchParams.get('desde') ?? '';
  const to = url.searchParams.get('hasta') ?? '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) return new Response('Bad request', { status: 400 });
  const m = MESSAGES[await getLocale()];
  const token = (await cookies()).get(SESSION_COOKIE)?.value ?? '';
  const res = await fetch(`${apiUrl()}/v1/spaces/${session.activeSpaceId}/evidence`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: `${SESSION_COOKIE}=${token}` },
    body: JSON.stringify({ from, to, names: m.accountNames, labels: m.evidence.pack }),
    cache: 'no-store',
  }).catch(() => null);
  if (!res?.ok) return new Response(res ? await res.text() : 'Unavailable', { status: res?.status ?? 502, headers: { 'content-type': 'application/json' } });
  return new Response(res.body, {
    headers: {
      'content-type': 'application/zip',
      'content-disposition': res.headers.get('content-disposition') ?? `attachment; filename="evidencia-${from}-${to}.zip"`,
      'cache-control': 'no-store',
    },
  });
}
