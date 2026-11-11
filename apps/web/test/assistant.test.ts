import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ASSISTANT_CANNOT, ASSISTANT_SEES, EXPLAINABLE_FIGURES, formatMoney, LOCALES } from '@ufe/shared';
import { describe, expect, it } from 'vitest';
import { evidenceHref, spendFromDraft, splitCitations } from '@/lib/assistant';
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

describe('E32 / US-134 drafts', () => {
  it('FR-318: the purchase is recorded only from the person’s own submit — never on its own', () => {
    const c = readFileSync(join(WEB, 'components/AssistantDrafts.tsx'), 'utf8');
    expect(c).not.toMatch(/useEffect/);
    // The only call that records is inside the form's submit handler, through the ordinary purchase route.
    expect(c.match(/\/spending`/g)).toHaveLength(1);
    expect(c.indexOf('/spending`')).toBeGreaterThan(c.indexOf('async function record('));
    expect(c).toContain('m.drafts.notRecorded');
  });

  it('records what the person sees in the form, as one line for the whole amount', () => {
    expect(spendFromDraft({ payee: ' Edesur ', spentOn: '2026-11-13', amountMinor: '185000', paymentAccountId: 'a', categoryAccountId: 'c' })).toEqual({
      payee: 'Edesur',
      spentOn: '2026-11-13',
      paymentAccountId: 'a',
      totalMinor: '185000',
      lines: [{ categoryAccountId: 'c', amountMinor: '185000' }],
    });
    expect(spendFromDraft({ payee: '', spentOn: '2026-11-13', amountMinor: '1', paymentAccountId: 'a', categoryAccountId: 'c' })).not.toHaveProperty('payee');
  });

  it('every reason a draft is not made has words, in every language', () => {
    for (const locale of LOCALES) {
      const r = MESSAGES[locale].assistant.drafts.reasons;
      expect(Object.keys(r).sort()).toEqual(['amount_not_typed', 'date_not_typed', 'declined', 'default', 'malformed', 'not_understood', 'unknown_account']);
    }
  });
});
