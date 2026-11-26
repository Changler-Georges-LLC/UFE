import { app, BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent, session, shell } from 'electron';
import { readFileSync } from 'node:fs';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { appOrigin, CHANNELS, extensionsFor, mayOpenExternally, pickLimit, safeFileName, staysInApp, typeOf } from './policy';

/**
 * US-071 / FR-141: the desktop program for the owner who works alone — the production web app in its
 * own window, unmodified. It holds no business logic and no database (FR-143); what only a desktop can
 * do is reached through the adapter in preload.ts, and each of those has a web behaviour too (FR-142).
 */
const ORIGIN = appOrigin(process.env.UFE_URL ?? bundledUrl(), app.isPackaged);

/**
 * A packaged shell opened from the Finder has no environment to read: the address it shows is written
 * into the bundle, as `ufe-url.txt` beside its code, when it is packaged. The same rule applies to it —
 * https, or localhost for a build that tests the local app.
 */
function bundledUrl(): string | undefined {
  try {
    return readFileSync(join(app.getAppPath(), 'ufe-url.txt'), 'utf8').trim() || undefined;
  } catch {
    return undefined;
  }
}

/** Only the app's own pages may use the adapter. */
function fromApp(event: IpcMainInvokeEvent): boolean {
  return staysInApp(ORIGIN, event.senderFrame?.url ?? '');
}

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    title: 'UFE',
    backgroundColor: '#F3F4EF',
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  });
  // Leaving the app's origin happens in the system browser, never inside this window.
  win.webContents.on('will-navigate', (event, url) => {
    if (staysInApp(ORIGIN, url)) return;
    event.preventDefault();
    if (mayOpenExternally(url)) void shell.openExternal(url);
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (staysInApp(ORIGIN, url)) return { action: 'allow' };
    if (mayOpenExternally(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  void win.loadURL(`${ORIGIN}/inicio`);
}

ipcMain.handle(CHANNELS.info, (event) => (fromApp(event) ? { shell: 'desktop', version: app.getVersion(), platform: process.platform } : null));

/** A file the web app produced (an export, a CSV), saved where the person chooses (FR-142). */
ipcMain.handle(CHANNELS.saveFile, async (event, name: unknown, data: unknown) => {
  if (!fromApp(event) || !(data instanceof ArrayBuffer || ArrayBuffer.isView(data))) return { saved: false };
  const win = BrowserWindow.fromWebContents(event.sender);
  const options = { defaultPath: join(app.getPath('downloads'), safeFileName(name)) };
  const choice = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
  if (choice.canceled || !choice.filePath) return { saved: false };
  const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  await writeFile(choice.filePath, bytes);
  return { saved: true };
});

/** The folder last picked from, so the next pick starts there; forgotten on sign-out. */
let lastFolder: string | null = null;

/**
 * US-072 / FR-147: a file from this computer, chosen in the system's own dialog, handed to the page
 * as a name, a type and its bytes — never its path — and uploaded by the page through the same API.
 */
ipcMain.handle(CHANNELS.pickFile, async (event, accept: unknown, maxBytes: unknown) => {
  if (!fromApp(event)) return null;
  const win = BrowserWindow.fromWebContents(event.sender);
  const extensions = extensionsFor(accept);
  const options = {
    properties: ['openFile' as const],
    ...(lastFolder ? { defaultPath: lastFolder } : {}),
    filters: extensions[0] === '*' ? [] : [{ name: 'UFE', extensions }],
  };
  const choice = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
  const path = choice.filePaths[0];
  if (choice.canceled || !path) return null;
  lastFolder = dirname(path);
  const name = basename(path);
  const size = (await stat(path)).size;
  // Too large is said before it is read, so an enormous file never fills memory.
  if (size > pickLimit(maxBytes)) return { error: 'too_large', name, size };
  const bytes = await readFile(path);
  return { name, type: typeOf(name), data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
});

/** AC-13.6: signing out leaves nothing behind — cookies, storage and the HTTP cache are cleared. */
ipcMain.handle(CHANNELS.signedOut, async (event) => {
  if (!fromApp(event)) return { cleared: false };
  lastFolder = null;
  await session.defaultSession.clearStorageData();
  await session.defaultSession.clearCache();
  return { cleared: true };
});

app.whenReady().then(() => {
  // Nothing in the app needs the camera, microphone or location on the desktop.
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
