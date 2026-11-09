import type { DeliveryMode, NotificationCategory, NotificationKind } from '@ufe/shared';

export { NOTIFICATION_KINDS, type NotificationKind } from '@ufe/shared';

/** US-083: a notification, as GET /v1/me/notifications gives it. */
export interface Notification {
  id: string;
  kind: NotificationKind;
  space: { id: string; kind: 'personal' | 'household' | 'business'; name: string | null } | null;
  href: string;
  details: Record<string, string>;
  createdAt: string;
  read: boolean;
  /** US-084: held for the weekly digest. */
  delivery: 'instant' | 'digest';
}

/** US-084: GET /v1/me/notifications/preferences. */
export interface NotificationPreferences {
  categories: NotificationCategory[];
  cannotTurnOff: NotificationCategory[];
  spaces: { space: { id: string; kind: 'personal' | 'household' | 'business'; name: string | null }; modes: Partial<Record<NotificationCategory, DeliveryMode>> }[];
}

/** Only a path inside the app: a notification never sends anyone elsewhere. */
export function safeHref(href: string): string {
  return href.startsWith('/') && !href.startsWith('//') && !href.includes('\\') ? href : '/avisos';
}
