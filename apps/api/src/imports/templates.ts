import { OTHER_INSTITUTION } from '@ufe/shared';
import { type ColumnMapping, COLUMNS } from '../business/statement-parser';

type Column = (typeof COLUMNS)[number];

/**
 * E26 / US-117 / FR-265: one version of how an institution writes its statement file. Each column is named
 * by its header exactly as the institution prints it (folded to plain lowercase ASCII); a file is read by a
 * version only when every one of those headers is there. A version is never edited once shipped: when an
 * institution changes its file, a new version is added, and the old one keeps reading the old files.
 */
export interface StatementTemplate {
  institution: string;
  version: number;
  status: 'current' | 'previous';
  columns: Partial<Record<Column, string>>;
}

export interface Institution {
  id: string;
  name: string;
  /** Formats made up for testing; a real institution's template is built from a real statement it issued. */
  sample: boolean;
}

/**
 * The registry. Only sample institutions for now: no template is written from a guess at a real bank's
 * file, so a real institution is added once one of its statements is in hand. Until then, everything else
 * takes the fallback — CSV with a mapping, or the notebook — which works for any institution (FR-266).
 */
export const INSTITUTIONS: readonly Institution[] = [
  { id: 'banco_prueba', name: 'Banco de Prueba', sample: true },
  { id: 'cooperativa_prueba', name: 'Cooperativa de Prueba', sample: true },
];

export const TEMPLATES: readonly StatementTemplate[] = [
  { institution: 'banco_prueba', version: 1, status: 'previous', columns: { date: 'fecha', description: 'descripcion', amount: 'monto', balance: 'saldo' } },
  {
    institution: 'banco_prueba',
    version: 2,
    status: 'current',
    columns: { date: 'fecha posteo', description: 'concepto', reference: 'no. referencia', out: 'debito', in: 'credito', balance: 'balance' },
  },
  {
    institution: 'cooperativa_prueba',
    version: 1,
    status: 'current',
    columns: { date: 'fecha transaccion', description: 'detalle', out: 'retiros', in: 'depositos', balance: 'saldo' },
  },
];

/** What an import records: the institution and the version that read it, e.g. `banco_prueba@2`. */
export const templateVersion = (t: Pick<StatementTemplate, 'institution' | 'version'>) => `${t.institution}@${t.version}`;

/** The template behind a recorded version, if it was one — so an import can be traced to what read it. */
export function parseTemplateVersion(v: string): { institution: string; version: number } | null {
  const m = /^([a-z_]+)@([1-9][0-9]*)$/.exec(v);
  return m ? { institution: m[1]!, version: Number(m[2]) } : null;
}

export const isSupported = (institution: string) => institution !== OTHER_INSTITUTION && INSTITUTIONS.some((i) => i.id === institution);

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');

/** The newest of the institution's versions whose every header the file has, with where each column is. */
export function matchTemplate(institution: string, header: string[]): { template: StatementTemplate; mapping: ColumnMapping } | null {
  const folded = header.map(fold);
  const versions = TEMPLATES.filter((t) => t.institution === institution).sort((a, b) => b.version - a.version);
  for (const template of versions) {
    const mapping: ColumnMapping = {};
    let all = true;
    for (const [col, name] of Object.entries(template.columns) as [Column, string][]) {
      const i = folded.indexOf(name);
      if (i < 0) {
        all = false;
        break;
      }
      mapping[col] = i;
    }
    if (all) return { template, mapping };
  }
  return null;
}

/** Same columns at the same places: the person kept the template's reading rather than mapping their own. */
export function sameMapping(a: ColumnMapping, b: ColumnMapping): boolean {
  return COLUMNS.every((c) => a[c] === b[c]);
}
