import { DEFAULT_LOCALE, isLocale, type Locale } from '@ufe/shared';
import en from '@/messages/en.json';
import es from '@/messages/es.json';
import fr from '@/messages/fr.json';

/** The Spanish file is the source of truth; the others must have the same keys. */
export type Messages = typeof es;

export const MESSAGES: Record<Locale, Messages> = { es, en, fr };

export const LOCALE_COOKIE = 'ufe_locale';

export const LOCALE_NAMES: Record<Locale, string> = {
  es: 'Español',
  en: 'English',
  fr: 'Français',
};

export function resolveLocale(value: string | undefined): Locale {
  return isLocale(value) ? value : DEFAULT_LOCALE;
}

/** Fills `{name}` placeholders. */
export function format(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => values[key] ?? match);
}
