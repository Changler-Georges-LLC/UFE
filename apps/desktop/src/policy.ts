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
} as const;
