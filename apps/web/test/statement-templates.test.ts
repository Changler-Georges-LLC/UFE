import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { IMPORT_FALLBACK_REASONS, LOCALES, PARSE_CONFIDENCES } from '@ufe/shared';
import { describe, expect, it } from 'vitest';
import { MESSAGES } from '@/lib/i18n';

const WEB = join(__dirname, '..');

describe('US-117 statements from any institution', () => {
  it('AC-26.2, FR-266: every fallback is explained, in every language, and both ways in are offered beside it', () => {
    for (const locale of LOCALES) {
      const t = MESSAGES[locale].fileImport;
      expect(Object.keys(t.fallback).sort()).toEqual([...IMPORT_FALLBACK_REASONS].sort());
      for (const r of IMPORT_FALLBACK_REASONS) expect(t.fallback[r].length, `${locale} ${r}`).toBeGreaterThan(60);
      expect(t.institutionOther.length).toBeGreaterThan(3);
    }
    const importer = readFileSync(join(WEB, 'components/FileImporter.tsx'), 'utf8');
    const block = importer.slice(importer.indexOf('{preview.fallback && ('), importer.indexOf('FR-268'));
    expect(block).toContain('m.fallback[preview.fallback.reason]');
    expect(block).toContain('#${id}-mapping');
    expect(block).toContain('href="/cuaderno"');
  });

  it('FR-267, AC-26.3: unreadable lines are each named, with a way to enter them by hand', () => {
    const importer = readFileSync(join(WEB, 'components/FileImporter.tsx'), 'utf8');
    const block = importer.slice(importer.indexOf('{preview.unreadable.length > 0 && ('), importer.indexOf('{preview.refused.length > 0'));
    expect(block).toContain('m.unreadableLine, { line: String(u.line)');
    expect(block).toContain('href="/cuaderno"');
  });

  it('FR-268, AC-26.4: every confidence has words, and the import history shows what read each import and how surely', () => {
    for (const locale of LOCALES) {
      const t = MESSAGES[locale].fileImport;
      expect(Object.keys(t.confidence).sort()).toEqual([...PARSE_CONFIDENCES].sort());
      expect(t.confidenceLabel).toContain('{confidence}');
      expect(t.historyTemplate).toMatch(/\{name\}.*\{version\}/);
    }
    const page = readFileSync(join(WEB, 'app/importar/page.tsx'), 'utf8');
    expect(page).toContain('t.confidence[b.parseConfidence]');
    expect(page).toContain('readWith(b)');
  });
});
