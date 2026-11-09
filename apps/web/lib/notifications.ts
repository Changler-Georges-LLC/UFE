/** US-083: a notification, as GET /v1/me/notifications gives it. */
export const NOTIFICATION_KINDS = ['obligation_due', 'promise_due', 'document_expiring', 'trial_ending', 'charge_failed', 'member_joined'] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

export interface Notification {
  id: string;
  kind: NotificationKind;
  space: { id: string; kind: 'personal' | 'household' | 'business'; name: string | null } | null;
  href: string;
  details: Record<string, string>;
  createdAt: string;
  read: boolean;
}

/** Only a path inside the app: a notification never sends anyone elsewhere. */
export function safeHref(href: string): string {
  return href.startsWith('/') && !href.startsWith('//') && !href.includes('\\') ? href : '/avisos';
}
