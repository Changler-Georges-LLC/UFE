import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { appOrigin, CHANNELS, extensionsFor, MAX_PICK_BYTES, mayOpenExternally, pickLimit, safeFileName, staysInApp, typeOf } from '../src/policy';
// @ts-expect-error — a plain .mjs script, tested as the build runs it.
import { gate } from '../scripts/gate.mjs';

const SRC = join(__dirname, '../src');
const read = (f: string) => readFileSync(join(SRC, f), 'utf8');

describe('US-071 the desktop shell', () => {
  it('AC-13.1: shows the production web app itself — no copy of it, and no logic beyond the adapter', () => {
    // The whole shell: a window, its rules, and the adapter. A new file here is a decision, not a drift.
    expect(readdirSync(SRC).sort()).toEqual(['main.ts', 'policy.ts', 'preload.ts']);
    const all = readdirSync(SRC).map(read).join('\n');
    // It never bundles or imports the web app, the API or their shared code: it loads the deployed origin.
    expect(all).not.toMatch(/from ['"](@ufe\/|\.\.\/\.\.\/(web|api)|\.\.\/web|\.\.\/api)/);
    expect(all).not.toMatch(/loadFile\(|file:\/\//);
    expect(read('main.ts')).toContain('win.loadURL(`${ORIGIN}/inicio`)');
    // No database of its own (FR-143).
    expect(all).not.toMatch(/sqlite|better-sqlite|indexeddb|leveldb|new Database/i);
  });

  it('FR-142: the adapter is exactly the channels, and matches what the web side expects', () => {
    const preload = read('preload.ts');
    const exposed = [...preload.matchAll(/^\s{2}(\w+): \(/gm)].map((m) => m[1]).sort();
    expect(exposed).toEqual(Object.keys(CHANNELS).sort());
    // A sandboxed preload may load only Electron, so it names the channels itself — the same ones.
    expect(preload).not.toMatch(/from '\.\//);
    expect([...preload.matchAll(/invoke\('([^']+)'/g)].map((m) => m[1]).sort()).toEqual(Object.values(CHANNELS).sort());
    const web = readFileSync(join(__dirname, '../../web/lib/native.ts'), 'utf8');
    const expected = /export interface NativeAdapter \{([\s\S]*?)\n\}/.exec(web)![1]!;
    expect([...expected.matchAll(/^\s{2}(\w+)\(/gm)].map((m) => m[1]).sort()).toEqual(exposed);
    // Safe defaults: an isolated, sandboxed page with no Node.
    const main = read('main.ts');
    for (const flag of ['contextIsolation: true', 'nodeIntegration: false', 'sandbox: true']) expect(main).toContain(flag);
  });

  it('stays on its own origin; links elsewhere go to the browser, and only safe ones', () => {
    expect(appOrigin('https://app.ufe.do/inicio', true)).toBe('https://app.ufe.do');
    expect(appOrigin(undefined, false)).toBe('http://localhost:3000');
    expect(() => appOrigin(undefined, true)).toThrow(/UFE_URL is required/);
    expect(() => appOrigin('http://app.ufe.do', true)).toThrow(/https/);
    expect(staysInApp('https://app.ufe.do', 'https://app.ufe.do/ventas')).toBe(true);
    expect(staysInApp('https://app.ufe.do', 'https://app.ufe.do.evil.test/')).toBe(false);
    expect(staysInApp('https://app.ufe.do', 'nonsense')).toBe(false);
    expect(mayOpenExternally('https://dgii.gov.do')).toBe(true);
    expect(mayOpenExternally('mailto:ayuda@ufe.do')).toBe(true);
    expect(mayOpenExternally('file:///etc/passwd')).toBe(false);
    expect(mayOpenExternally('javascript:alert(1)')).toBe(false);
    expect(safeFileName('../ufe-todo 2026/11.zip')).toBe('_ufe-todo 2026_11.zip');
    expect(safeFileName(undefined)).toBe('ufe-descarga');
  });

  it('packages the production app at www.ufefinancial.com, the origin the window keeps', () => {
    const scripts = JSON.parse(readFileSync(join(__dirname, '../package.json'), 'utf8')).scripts;
    const PROD = 'https://www.ufefinancial.com';
    expect(scripts['package:mac']).toBe(`scripts/package-mac.sh ${PROD}`);
    expect(scripts['package:windows']).toBe(`scripts/package-windows.sh ${PROD}`);
    const origin = appOrigin(PROD, true);
    expect(staysInApp(origin, `${PROD}/inicio`)).toBe(true);
    expect(staysInApp(origin, 'https://www.ufefinancial.com/entrar?next=%2Finicio')).toBe(true);
    // The bare domain only redirects to www; a page on it would leave for the browser, not load here.
    expect(staysInApp(origin, 'https://ufefinancial.com/inicio')).toBe(false);
    expect(staysInApp(origin, 'https://ufe-35sv.vercel.app/inicio')).toBe(false);
  });

  it('US-072 / FR-147: the native dialog shows what the input accepts; the page gets a name, a type and bytes, never a path', () => {
    expect(extensionsFor('image/jpeg,image/png,image/webp,image/heic,application/pdf')).toEqual(['heic', 'jpeg', 'jpg', 'pdf', 'png', 'webp']);
    expect(extensionsFor('.csv,.tsv,text/csv,text/tab-separated-values,text/plain')).toEqual(['csv', 'tsv', 'txt']);
    expect(extensionsFor('.zip,application/zip')).toEqual(['zip']);
    expect(extensionsFor('image/*')).toEqual(['heic', 'jpeg', 'jpg', 'png', 'webp']);
    expect(extensionsFor('')).toEqual(['*']);
    expect(typeOf('Factura Ñ.PDF')).toBe('application/pdf');
    expect(typeOf('estado.csv')).toBe('text/csv');
    expect(typeOf('sin-extension')).toBe('application/octet-stream');
    expect(pickLimit(5 * 1024 * 1024)).toBe(5 * 1024 * 1024);
    expect(pickLimit(10e9)).toBe(MAX_PICK_BYTES);
    expect(pickLimit('mucho')).toBe(MAX_PICK_BYTES);
    const main = read('main.ts');
    const handler = main.slice(main.indexOf('CHANNELS.pickFile'), main.indexOf('/** AC-13.6'));
    // What goes back to the page: never the path it came from.
    expect(handler).toMatch(/return \{ name, type: typeOf\(name\), data:/);
    expect(handler).not.toMatch(/return \{[^}]*path/);
    // Refused by size before it is read.
    expect(handler.indexOf('too_large')).toBeLessThan(handler.indexOf('readFile('));
  });

  it('FR-146, AC-13.5: a failing web suite refuses the shell build — the build is not even tried', () => {
    const calls: string[] = [];
    const errors: string[] = [];
    const log = { error: (m: string) => errors.push(m) };
    const failingTests = (_cmd: string, args: string[]) => (calls.push(args[3]!), args[3] !== 'test');
    expect(gate(failingTests, log)).toBe(false);
    expect(calls).toEqual(['test']);
    expect(errors[0]).toMatch(/refused/);

    calls.length = 0;
    expect(gate((_c: string, args: string[]) => (calls.push(args[3]!), args[3] !== 'build'), log)).toBe(false);
    expect(calls).toEqual(['test', 'build']);
    expect(gate(() => true, log)).toBe(true);
  });
});
