/**
 * US-071 / FR-141, FR-142: the shell's rules, kept apart from Electron so they can be tested. There is
 * no business logic here and none anywhere in the shell: it shows the production web app, and lets it
 * reach a few native things through the adapter. Nothing else.
 */

/** Where the web app lives. A packaged shell must be told; a development one defaults to the local server. */
export function appOrigin(configured: string | undefined, packaged: boolean): string {
  if (configured) {
    const url = new URL(configured);
    if (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname)) {
      throw new Error(`UFE_URL must be https (or localhost while developing): ${configured}`);
    }
    return url.origin;
  }
  if (packaged) throw new Error('UFE_URL is required for a packaged shell.');
  return 'http://localhost:3000';
}

/** The window only ever shows the app's own origin; any other link opens in the person's browser. */
export function staysInApp(origin: string, target: string): boolean {
  try {
    return new URL(target).origin === origin;
  } catch {
    return false;
  }
}

/** Links that may leave for the system browser: the web, and email — never file:, javascript: or custom schemes. */
export function mayOpenExternally(target: string): boolean {
  try {
    return ['https:', 'http:', 'mailto:'].includes(new URL(target).protocol);
  } catch {
    return false;
  }
}

/** A suggested file name from the web app, made safe for a save dialog. */
export function safeFileName(name: unknown): string {
  const text = typeof name === 'string' ? name : '';
  const cleaned = text.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '').slice(0, 120).trim();
  return cleaned || 'ufe-descarga';
}

/** The adapter's channels — the whole of what the web app can ask the shell for. */
export const CHANNELS = {
  info: 'ufe:info',
  saveFile: 'ufe:save-file',
  signedOut: 'ufe:signed-out',
  pickFile: 'ufe:pick-file',
} as const;

/** The largest file the shell will read for the page: a full restore archive (US-066). */
export const MAX_PICK_BYTES = 300 * 1024 * 1024;

const TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  heic: 'image/heic',
  pdf: 'application/pdf',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  txt: 'text/plain',
  zip: 'application/zip',
};

/**
 * US-072 / FR-147: an HTML `accept` list ("image/jpeg,.csv,text/plain") as the extensions a native
 * dialog filters on. Unknown or empty means any file — the API still checks what arrives.
 */
export function extensionsFor(accept: unknown): string[] {
  if (typeof accept !== 'string' || accept.trim() === '') return ['*'];
  const out = new Set<string>();
  for (const raw of accept.split(',').map((a) => a.trim().toLowerCase())) {
    if (raw.startsWith('.')) out.add(raw.slice(1));
    else if (raw.endsWith('/*')) for (const [ext, type] of Object.entries(TYPES)) type.startsWith(raw.slice(0, -1)) && out.add(ext);
    else for (const [ext, type] of Object.entries(TYPES)) if (type === raw) out.add(ext);
  }
  return out.size ? [...out].sort() : ['*'];
}

/** The type a picked file is sent as, from its extension — the API sniffs the bytes anyway. */
export function typeOf(fileName: string): string {
  const ext = /\.([a-z0-9]+)$/i.exec(fileName)?.[1]?.toLowerCase() ?? '';
  return TYPES[ext] ?? 'application/octet-stream';
}

/** How large a pick the page may ask for: what it asks, never beyond the shell's ceiling. */
export function pickLimit(asked: unknown): number {
  return typeof asked === 'number' && Number.isFinite(asked) && asked > 0 ? Math.min(asked, MAX_PICK_BYTES) : MAX_PICK_BYTES;
}
