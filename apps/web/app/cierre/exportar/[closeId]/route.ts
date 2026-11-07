import { closeRecordHtml } from '@/lib/close-export';
import { MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import type { ChangeView, CloseView } from '@/lib/periods';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

/**
 * FR-112: GET /cierre/exportar/:closeId — the close record as one standalone HTML file, to keep,
 * send to an accountant or print, readable without UFE.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ closeId: string }> }) {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) return new Response('Unauthorized', { status: 401 });
  const spaceId = session.activeSpaceId;
  const { closeId } = await params;
  if (!/^[0-9a-f-]{36}$/.test(closeId)) return new Response('Not found', { status: 404 });
  const [detail, closes, snapshot, changes] = await Promise.all([
    apiGet<{ space: Omit<SpaceSummary, 'isActive'> }>(`/v1/spaces/${spaceId}`),
    apiGet<{ closes: CloseView[] }>(`/v1/spaces/${spaceId}/periods/closes`),
    apiGet<{ statements: string; statementsHash: string }>(`/v1/spaces/${spaceId}/periods/closes/${closeId}/snapshot`),
    apiGet<{ changes: ChangeView[] }>(`/v1/spaces/${spaceId}/periods/closes/${closeId}/changes`),
  ]);
  if (!detail.ok || !closes.ok || !snapshot.ok || !changes.ok) return new Response('Not found', { status: 404 });
  const close = closes.data.closes.find((c) => c.id === closeId);
  if (!close) return new Response('Not found', { status: 404 });
  const locale = await getLocale();
  const html = closeRecordHtml(
    {
      close,
      statements: snapshot.data.statements,
      changes: changes.data.changes,
      reopened: closes.data.closes.filter((c) => c.month === close.month && c.id !== close.id && c.reopenedAt),
      generatedAt: new Date().toISOString(),
      timezone: detail.data.space.timezone,
    },
    MESSAGES[locale],
    locale,
  );
  return new Response(html, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'content-disposition': `attachment; filename="cierre-${close.month}.html"`,
      'cache-control': 'no-store',
    },
  });
}
