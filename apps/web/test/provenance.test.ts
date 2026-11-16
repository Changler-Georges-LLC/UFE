import { LOCALES } from '@ufe/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ageText, FreshnessLabel } from '@/components/FreshnessLabel';
import { MESSAGES } from '@/lib/i18n';

const fact = { fetchedAt: '2026-11-14T15:00:00Z', freshUntil: '2026-11-16T03:00:00Z' };

describe('US-107 a stale figure is never shown as current', () => {
  it('AC-23.1: past its window it says its age and carries nothing of the verified treatment — in every language', () => {
    for (const locale of LOCALES) {
      const t = MESSAGES[locale].connections.balances;
      const render = (now: string) => renderToStaticMarkup(createElement(FreshnessLabel, { fact, provider: 'Banco de Prueba', now: new Date(now), locale, t }));
      const fresh = render('2026-11-14T18:00:00Z');
      expect(fresh).toContain('data-label="verified"');
      expect(fresh).toContain('Banco de Prueba');
      const stale = render('2026-11-17T15:00:00Z');
      expect(stale).toContain('data-label="stale"');
      expect(stale).not.toContain('verified');
      expect(stale).not.toContain('tag-green');
      expect(stale).not.toContain('Banco de Prueba');
      expect(stale).toContain(t.stale);
      // Its age, in words.
      expect(stale).toContain(ageText(3 * 86_400, locale));
    }
  });

  it('the label is decided from the window itself, whatever the caller thought', () => {
    const t = MESSAGES.es.connections.balances;
    const html = renderToStaticMarkup(createElement(FreshnessLabel, { fact: { ...fact, label: 'verified' } as typeof fact, provider: 'X', now: new Date('2026-11-16T03:00:00Z'), locale: 'es', t }));
    expect(html).toContain('data-label="stale"');
  });

  it('ages read naturally', () => {
    expect(ageText(30, 'es')).toBe('hace 1 minuto');
    expect(ageText(3 * 3600, 'es')).toBe('hace 3 horas');
    expect(ageText(37 * 3600, 'en')).toBe('37 hours ago');
    expect(ageText(3 * 86_400, 'fr')).toBe('il y a 3 jours');
  });
});

describe('US-108 five labels, one way everywhere', () => {
  it('FR-239: each figure says what it is — five labels, each with a name and a meaning, in every language', async () => {
    const { FIGURE_LABELS } = await import('@ufe/shared');
    const { FigureLabel } = await import('@/components/FigureLabel');
    for (const locale of LOCALES) {
      const m = MESSAGES[locale].figureLabels;
      expect(Object.keys(m.labels)).toEqual([...FIGURE_LABELS]);
      expect(Object.keys(m.help)).toEqual([...FIGURE_LABELS]);
      expect(new Set(Object.values(m.labels)).size).toBe(5);
      for (const label of FIGURE_LABELS) {
        const html = renderToStaticMarkup(createElement(FigureLabel, { label, m }));
        expect(html).toContain(`data-label="${label}"`);
        expect(html.match(/data-label="/g)).toHaveLength(1);
      }
    }
  });

  it('an estimate and the available figure carry their labels too', async () => {
    const { Estimate } = await import('@/components/Treatment');
    expect(renderToStaticMarkup(createElement(Estimate, { label: 'Estimado', basis: 'Si pagas lo mismo.', children: 'RD$1.00' }))).toContain('data-label="estimated"');
    const { readFileSync } = await import('node:fs');
    expect(readFileSync(`${__dirname}/../components/AvailablePanel.tsx`, 'utf8')).toContain('data-label="computed"');
  });
});
