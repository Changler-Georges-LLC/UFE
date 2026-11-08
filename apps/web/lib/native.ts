import { deviceQueue } from './offline';

/**
 * US-071 / FR-142, AC-13.2: the web side of the adapter. In the desktop shell, `window.ufeNative` is
 * there and a few things are done natively; everywhere else — every browser, the phone — the same call
 * does the web thing. Nothing in the app asks which it is running in except through here.
 */
export interface NativeAdapter {
  info(): Promise<{ shell: 'desktop'; version: string; platform: string } | null>;
  saveFile(name: string, data: ArrayBuffer): Promise<{ saved: boolean }>;
  signedOut(): Promise<{ cleared: boolean }>;
  /** US-072: a file from this computer, through the system's dialog. Null when the person cancels. */
  pickFile(accept: string, maxBytes?: number): Promise<PickedFile | { error: 'too_large'; name: string; size: number } | null>;
}

export interface PickedFile {
  name: string;
  type: string;
  data: ArrayBuffer;
}

type Host = { ufeNative?: Partial<NativeAdapter>; localStorage?: Pick<Storage, 'length' | 'key' | 'removeItem'> };

const host = (): Host => (typeof window === 'undefined' ? {} : (window as unknown as Host));

/** The desktop adapter, only when every capability is really there. */
export function desktop(h: Host = host()): NativeAdapter | null {
  const n = h.ufeNative;
  return n && typeof n.info === 'function' && typeof n.saveFile === 'function' && typeof n.signedOut === 'function' && typeof n.pickFile === 'function' ? (n as NativeAdapter) : null;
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
export async function forgetDevice(h: Host = host(), queue: { wipe(): Promise<void> } | null = deviceQueue()): Promise<void> {
  // US-073 / AC-13.6: entries kept offline, and every space's key, go too.
  await queue?.wipe();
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

/**
 * US-072 / FR-147, AC-13.2: in the desktop shell, every file input in the app opens the system's own
 * dialog through the adapter — filtered to what the input accepts, starting where the last file came
 * from — and the chosen file reaches the page exactly as a browser would hand it over, so each form
 * uploads it through the same API as on the web. Without the shell this does nothing: the browser's
 * own picker is the behaviour. One listener covers every input, including ones added later.
 */
type FileInputLike = { tagName: string; type: string; disabled: boolean; accept: string; dataset: Record<string, string | undefined>; files: unknown; dispatchEvent(e: Event): boolean };
type ClickTarget = Pick<Document, 'addEventListener' | 'removeEventListener'>;

const listOf = (file: File): FileList => {
  const transfer = new DataTransfer();
  transfer.items.add(file);
  return transfer.files;
};

export function installFilePicker(doc: ClickTarget, h: Host = host(), onTooLarge: (name: string) => void = () => {}, toFiles: (file: File) => unknown = listOf): () => void {
  const native = desktop(h);
  if (!native) return () => {};
  const onClick = (event: Event) => {
    const input = event.target as Partial<FileInputLike> | null;
    if (!input || input.tagName !== 'INPUT' || input.type !== 'file' || input.disabled) return;
    event.preventDefault();
    const maxBytes = Number(input.dataset?.maxBytes) || undefined;
    void native.pickFile(input.accept ?? '', maxBytes).then((picked) => {
      if (!picked) return;
      if ('error' in picked) return onTooLarge(picked.name);
      input.files = toFiles(new File([picked.data], picked.name, { type: picked.type }));
      input.dispatchEvent!(new Event('change', { bubbles: true }));
    });
  };
  // Capture: a click on a label reaches its input as a click too, and is caught before the browser's picker.
  doc.addEventListener('click', onClick, true);
  return () => doc.removeEventListener('click', onClick, true);
}
