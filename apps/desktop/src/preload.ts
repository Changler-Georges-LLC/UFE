import { contextBridge, ipcRenderer } from 'electron';

/**
 * US-071 / FR-142: the adapter — all the web app can ask of the desktop, as `window.ufeNative`. The
 * web app checks for it and, where it is absent, does the web thing instead (web/lib/native.ts).
 * A sandboxed preload can load nothing but Electron, so the channel names are written out here; a
 * test keeps them identical to policy.ts.
 */
contextBridge.exposeInMainWorld('ufeNative', {
  info: () => ipcRenderer.invoke('ufe:info'),
  saveFile: (name: string, data: ArrayBuffer) => ipcRenderer.invoke('ufe:save-file', name, data),
  signedOut: () => ipcRenderer.invoke('ufe:signed-out'),
  pickFile: (accept: string, maxBytes?: number) => ipcRenderer.invoke('ufe:pick-file', accept, maxBytes),
});
