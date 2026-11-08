import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { LOCALES } from '@ufe/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Estimate, Treatment } from '@/components/Treatment';
import { MESSAGES } from '@/lib/i18n';
import { PAYABLE_CLASSES, TREATMENT_CLASS, TREATMENTS } from '@/lib/treatments';

const WEB = join(__dirname, '..');

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (['node_modules', '.next', 'test'].includes(name)) return [];
    return statSync(path).isDirectory() ? walk(path) : path.endsWith('.tsx') ? [path] : [];
  });
}

describe('US-082 education, estimate, advice, filing — never mistaken for one another', () => {
  it('FR-168: four treatments, each its own class and label, in every language', () => {
    expect(new Set(Object.values(TREATMENT_CLASS)).size).toBe(4);
    for (const locale of LOCALES) {
      const t = MESSAGES[locale].treatments;
      expect(new Set(TREATMENTS.map((k) => t[k])).size).toBe(4);
    }
    for (const kind of TREATMENTS) {
      const html = renderToStaticMarkup(createElement(Treatment, { kind, label: 'x' }));
      // Exactly one kind on the element.
      expect(html.match(/data-treatment="/g)).toHaveLength(1);
      expect(html).toContain(`data-treatment="${kind}"`);
      for (const other of TREATMENTS.filter((o) => o !== kind)) expect(html).not.toContain(`treatment-${other}`);
    }
  });

  it('FR-169, AC-15.3: an estimate is one unit — label, figure and basis together — and never styled as payable', () => {
    const html = renderToStaticMarkup(createElement(Estimate, { label: 'Estimado', basis: 'Si pagas RD$5,000.00 al mes, con las tasas de hoy.', children: 'Intereses: RD$12,345.00' }));
    const unit = /^<span class="estimate" data-treatment="estimate"[^>]*>(.*)<\/span>$/.exec(html);
    expect(unit).not.toBeNull();
    expect(unit![1]).toContain('Estimado');
    expect(unit![1]).toContain('RD$12,345.00');
    expect(unit![1]).toContain('Si pagas RD$5,000.00 al mes');
    for (const c of PAYABLE_CLASSES) expect(html).not.toContain(c);
    // Without a basis there is no estimate to show.
    expect(renderToStaticMarkup(createElement(Estimate, { label: 'Estimado', basis: '  ', children: 'RD$1.00' }))).toBe('');
  });

  it('AC-15.3, everywhere: every estimate in the product passes its basis, and none wraps a payable amount', () => {
    const uses = walk(WEB).flatMap((file) => {
      const src = readFileSync(file, 'utf8');
      return [...src.matchAll(/<Estimate\b([\s\S]*?)<\/Estimate>/g)].map((m) => ({ file, block: m[1]! }));
    });
    // Goals, the payoff planner, an estimated asset value, and a net worth resting on estimates.
    expect(uses.length).toBeGreaterThanOrEqual(4);
    for (const { file, block } of uses) {
      expect(block, file).toMatch(/basis=\{/);
      for (const c of PAYABLE_CLASSES) expect(block, `${file} wraps ${c}`).not.toContain(c);
    }
  });
});
