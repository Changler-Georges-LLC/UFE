/**
 * A plain-text PDF, written by hand: A4 pages, the built-in Helvetica fonts, WinAnsi text — enough for a
 * draft a professional reads or prints, with no dependency. Each line is a size and a weight; long lines
 * wrap, and a header repeats on every page (E18: the draft says what it is on every page).
 */

export interface PdfLine {
  text: string;
  size?: number;
  bold?: boolean;
  /** Space before the line, in points. */
  gap?: number;
}

const PAGE_W = 595;
const PAGE_H = 842;
const MARGIN = 50;

/** WinAnsi (cp1252) for the characters outside Latin-1 that Spanish and French text uses. */
const CP1252: Record<string, number> = { '€': 0x80, '‚': 0x82, '„': 0x84, '…': 0x85, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97, '™': 0x99 };

function encode(text: string): string {
  let out = '';
  for (const ch of text) {
    const code = CP1252[ch] ?? ch.codePointAt(0)!;
    const byte = code <= 0xff ? code : ch === '→' ? 0x3e : 0x3f; // an arrow reads as ">", anything else unknown as "?"
    const c = String.fromCharCode(byte);
    out += c === '(' || c === ')' || c === '\\' ? `\\${c}` : byte < 0x20 || byte > 0x7e ? `\\${byte.toString(8).padStart(3, '0')}` : c;
  }
  return out;
}

/** Helvetica's average width is about half the size; a conservative wrap keeps lines inside the margin. */
function wrap(text: string, size: number): string[] {
  const max = Math.floor((PAGE_W - 2 * MARGIN) / (size * 0.52));
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let line = '';
  for (const w of words) {
    if (!line) line = w;
    else if (line.length + 1 + w.length <= max) line += ` ${w}`;
    else {
      lines.push(line);
      line = w;
    }
  }
  lines.push(line);
  return lines;
}

export function textPdf(header: string, lines: readonly PdfLine[]): Buffer {
  // Lay the lines out on pages, the header first on each.
  const pages: string[] = [];
  let ops: string[] = [];
  let y = 0;
  const startPage = () => {
    ops = [];
    y = PAGE_H - MARGIN;
    for (const h of wrap(header, 9)) {
      ops.push(`BT /F2 9 Tf ${MARGIN} ${y} Td (${encode(h)}) Tj ET`);
      y -= 12;
    }
    y -= 10;
  };
  startPage();
  for (const l of lines) {
    const size = l.size ?? 10;
    y -= l.gap ?? 0;
    for (const part of wrap(l.text, size)) {
      if (y - size < MARGIN) {
        pages.push(ops.join('\n'));
        startPage();
      }
      y -= size + 4;
      ops.push(`BT /${l.bold ? 'F2' : 'F1'} ${size} Tf ${MARGIN} ${y} Td (${encode(part)}) Tj ET`);
    }
  }
  pages.push(ops.join('\n'));

  // Objects: 1 catalog, 2 pages, 3 Helvetica, 4 Helvetica-Bold, then a page and its content per page.
  const objects: string[] = [];
  const kids = pages.map((_, i) => `${5 + i * 2} 0 R`).join(' ');
  objects.push('<< /Type /Catalog /Pages 2 0 R >>');
  objects.push(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  pages.forEach((content, i) => {
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${6 + i * 2} 0 R >>`);
    objects.push(`<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`);
  });

  let pdf = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}
