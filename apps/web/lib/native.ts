/**
 * US-071 / FR-142, AC-13.2: the web side of the adapter. In the desktop shell, `window.ufeNative` is
 * there and a few things are done natively; everywhere else — every browser, the phone — the same call
 * does the web thing. Nothing in the app asks which it is running in except through here.
 */
export interface NativeAdapter {
  info(): Promise<{ shell: 'desktop'; version: string; platform: string } | null>;
  saveFile(name: string, data: ArrayBuffer): Promise<{ saved: boolean }>;
  signedOut(): Promise<{ cleared: boolean }>;
}

type Host = { ufeNative?: Partial<NativeAdapter>; localStorage?: Pick<Storage, 'length' | 'key' | 'removeItem'> };

const host = (): Host => (typeof window === 'undefined' ? {} : (window as unknown as Host));

/** The desktop adapter, only when every capability is really there. */
export function desktop(h: Host = host()): NativeAdapter | null {
  const n = h.ufeNative;
  return n && typeof n.info === 'function' && typeof n.saveFile === 'function' && typeof n.signedOut === 'function' ? (n as NativeAdapter) : null;
}

/** A file the app made, kept by the person: a save dialog on the desktop, a download on the web. */
export async function saveFile(name: string, blob: Blob, h: Host = host()): Promise<'saved' | 'downloaded' | 'cancelled'> {
  const native = desktop(h);
  if (native) return (await native.saveFile(name, await blob.arrayBuffer())).saved ? 'saved' : 'cancelled';
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return 'downloaded';
}

/**
 * AC-13.6: after signing out nothing of the person stays on the device. The desktop clears its whole
 * store; a browser forgets what UFE kept in it (`ufe.*`), the cookie being gone already.
 */
export async function forgetDevice(h: Host = host()): Promise<void> {
  const native = desktop(h);
  if (native) {
    await native.signedOut();
    return;
  }
  const store = h.localStorage;
  if (!store) return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < store.length; i++) {
      const k = store.key(i);
      if (k?.startsWith('ufe.')) keys.push(k);
    }
    for (const k of keys) store.removeItem(k);
  } catch {
    // Storage blocked: there is nothing kept to forget.
  }
}

/** The file name a download response suggests, if any. */
export function filenameOf(disposition: string | null, fallback: string): string {
  const star = /filename\*=UTF-8''([^;]+)/i.exec(disposition ?? '');
  if (star) return decodeURIComponent(star[1]!);
  const plain = /filename="?([^";]+)"?/i.exec(disposition ?? '');
  return plain ? plain[1]! : fallback;
}
