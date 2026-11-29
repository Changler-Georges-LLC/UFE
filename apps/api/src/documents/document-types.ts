/** What a receipt can be. No HTML, no SVG: nothing that could run when opened. */
export const DOCUMENT_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf'] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];

/** A phone photo of a receipt fits comfortably; and Vercel refuses request bodies over 4.5 MB. */
export const MAX_DOCUMENT_BYTES = 4 * 1024 * 1024;

/** FR-130: what a space may keep in documents, all of them together; stated before any upload. */
export const SPACE_STORAGE_BYTES = 200 * 1024 * 1024;

/**
 * The type the bytes actually are, from their first bytes — never from what the client claimed.
 * Returns null for anything that is not one of the allowed types.
 */
export function sniffType(bytes: Buffer): DocumentType | null {
  const ascii = (start: number, end: number) => bytes.subarray(start, end).toString('latin1');
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (bytes.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  if (bytes.length >= 12 && ascii(4, 8) === 'ftyp' && ['heic', 'heix', 'mif1', 'msf1'].includes(ascii(8, 12))) return 'image/heic';
  if (bytes.length >= 5 && ascii(0, 5) === '%PDF-') return 'application/pdf';
  return null;
}
