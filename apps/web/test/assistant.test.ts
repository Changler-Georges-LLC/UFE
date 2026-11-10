import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ASSISTANT_CANNOT, ASSISTANT_SEES, EXPLAINABLE_FIGURES, formatMoney, LOCALES } from '@ufe/shared';
import { describe, expect, it } from 'vitest';
import { evidenceHref, splitCitations } from '@/lib/assistant';
import { MESSAGES } from '@/lib/i18n';
import { formatMinor } from '@/lib/money';

const WEB = join(__dirname, '..');

describe('E32 / US-132 the assistant explains', () => {
  it('FR-316: in every language it says it is an assistant, what it sees and what it cannot do — before anything else', () => {
    for (const locale of LOCALES) {
      const t = MESSAGES[locale].assistant;
      expect(Object.keys(t.sees).sort()).toEqual([...ASSISTANT_SEES].sort());
      expect(Object.keys(t.cannot).sort()).toEqual([...ASSISTANT_CANNOT].sort());
      expect(Object.keys(t.figures).sort()).toEqual([...EXPLAINABLE_FIGURES].sort());
    }
    const page = readFileSync(join(WEB, 'app/asistente/page.tsx'), 'utf8');
    expect(page.indexOf('about-title')).toBeLessThan(page.indexOf('<ExplainFigure'));
  });

  it('citations become links to the records, never raw brackets', () => {
    expect(splitCitations('Tienes RD$5.00 [r1] y nada más [r2].')).toEqual([{ text: 'Tienes RD$5.00 ' }, { ref: 'r1' }, { text: ' y nada más ' }, { ref: 'r2' }, { text: '.' }]);
    expect(evidenceHref({ ref: 'r1', kind: 'line', recordId: 'e1', label: '', templateKey: null, value: '', date: null })).toBe('/libro/asientos/e1');
    expect(evidenceHref({ ref: 'r1', kind: 'figure', recordId: null, label: '', templateKey: null, value: '', date: null })).toBeNull();
  });

  it('the assistant is handed amounts exactly as the page shows them, in every language', () => {
    for (const locale of LOCALES) for (const minor of ['0', '15000000', '-250050', '7']) expect(formatMoney(minor, 'DOP', locale)).toBe(formatMinor(minor, 'DOP', locale));
  });

  it('the figure on the page is UFE’s; the assistant’s words are marked as its own', () => {
    const c = readFileSync(join(WEB, 'components/ExplainFigure.tsx'), 'utf8');
    expect(c).toContain('view.figure.value');
    expect(c).toContain('m.answer.byAssistant');
    expect(c).not.toMatch(/dangerouslySetInnerHTML/);
  });
});

describe('E32 / US-133 rule questions', () => {
  it('every refusal names the institution to ask, in every language', () => {
    for (const locale of LOCALES) {
      const r = MESSAGES[locale].assistant.rules.refusals;
      for (const k of ['no_source', 'not_in_sources', 'uncited', 'unknown_citation', 'ungrounded_number', 'recommendation', 'declined', 'default'] as const) expect(r[k].length).toBeGreaterThan(20);
    }
    const c = readFileSync(join(WEB, 'components/RuleQuestion.tsx'), 'utf8');
    expect(c).toContain('view.refusal.channels.map');
    expect(c).toContain('rel="noopener noreferrer"');
  });
});
