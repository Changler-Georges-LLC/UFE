import { describe, expect, it } from 'vitest';
import { downloads } from '@/lib/downloads.server';
import { MESSAGES } from '@/lib/i18n';

describe('the introduction page’s download links', () => {
  it('offers only https addresses or site paths; anything else counts as not set, and shows as coming soon', () => {
    expect(downloads({})).toEqual({ mac: null, windows: null, appStore: null, googlePlay: null });
    expect(
      downloads({ UFE_DOWNLOAD_MAC: 'https://cdn.example/UFE.dmg', UFE_DOWNLOAD_WINDOWS: 'http://insecure.example/ufe.exe', UFE_APP_STORE_URL: '/descargas/ios', UFE_GOOGLE_PLAY_URL: 'javascript:alert(1)' }),
    ).toEqual({ mac: 'https://cdn.example/UFE.dmg', windows: null, appStore: '/descargas/ios', googlePlay: null });
    expect(downloads({ UFE_DOWNLOAD_MAC: '   ' }).mac).toBeNull();
  });
});

describe('the glossary', () => {
  it('files every term under a group that exists, in every language, with the same terms', () => {
    const ids = Object.keys(MESSAGES.es.glossary.terms).sort();
    for (const locale of ['es', 'en', 'fr'] as const) {
      const g = MESSAGES[locale].glossary;
      expect(Object.keys(g.terms).sort()).toEqual(ids);
      for (const t of Object.values(g.terms)) expect(Object.keys(g.groups)).toContain(t.group);
      // The group is a code, not words: it must not be translated.
      for (const id of ids) expect(g.terms[id as keyof typeof g.terms].group).toBe(MESSAGES.es.glossary.terms[id as keyof typeof g.terms].group);
    }
  });
});
