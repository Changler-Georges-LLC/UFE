'use client';

import { LOCALES, type Locale } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { LOCALE_COOKIE, LOCALE_NAMES } from '@/lib/i18n';

export function LanguageSwitcher({ current, label }: { current: Locale; label: string }) {
  const router = useRouter();

  function choose(locale: Locale) {
    document.cookie = `${LOCALE_COOKIE}=${locale}; path=/; max-age=31536000; samesite=lax`;
    router.refresh();
  }

  return (
    <div className="lang" role="group" aria-label={label}>
      {LOCALES.map((locale) => (
        <button
          key={locale}
          type="button"
          className="lang-option"
          lang={locale}
          aria-pressed={locale === current}
          onClick={() => choose(locale)}
        >
          {LOCALE_NAMES[locale]}
        </button>
      ))}
    </div>
  );
}
