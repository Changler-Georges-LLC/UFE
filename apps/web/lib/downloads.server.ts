/**
 * Where each app is downloaded from, set per deployment. A link that is not set yet is shown as "coming
 * soon" rather than as a dead link — the desktop builds and the store listings arrive after launch.
 */
export interface Downloads {
  mac: string | null;
  windows: string | null;
  appStore: string | null;
  googlePlay: string | null;
}

/** Only an https address (or a site-relative path) is offered; anything else counts as not set. */
function link(value: string | undefined): string | null {
  const v = value?.trim();
  if (!v) return null;
  if (v.startsWith('/')) return v;
  try {
    return new URL(v).protocol === 'https:' ? v : null;
  } catch {
    return null;
  }
}

export function downloads(env: Record<string, string | undefined> = process.env): Downloads {
  return {
    mac: link(env.UFE_DOWNLOAD_MAC),
    windows: link(env.UFE_DOWNLOAD_WINDOWS),
    appStore: link(env.UFE_APP_STORE_URL),
    googlePlay: link(env.UFE_GOOGLE_PLAY_URL),
  };
}
