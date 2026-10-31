import 'server-only';
import type { Locale } from '@ufe/shared';
import { cookies } from 'next/headers';
import { LOCALE_COOKIE, MESSAGES, type Messages, resolveLocale } from './i18n';

export async function getLocale(): Promise<Locale> {
  const store = await cookies();
  return resolveLocale(store.get(LOCALE_COOKIE)?.value);
}

export async function getMessages(): Promise<{ locale: Locale; m: Messages }> {
  const locale = await getLocale();
  return { locale, m: MESSAGES[locale] };
}
