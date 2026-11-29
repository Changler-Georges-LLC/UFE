import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Vercel runs functions with `--no-experimental-require-module`: CommonJS there cannot require() an
 * ES-module-only package. The compiled API is CommonJS, so api/index.js loads every such package with
 * import() first. This finds each package the API imports that cannot be required under that flag, and
 * checks the entry loads it — otherwise the API would start everywhere except on Vercel.
 */
const root = join(__dirname, '..');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? sources(path) : path.endsWith('.ts') ? [path] : [];
  });
}

function packagesImported(): string[] {
  const found = new Set<string>();
  for (const file of sources(join(root, 'src'))) {
    for (const m of readFileSync(file, 'utf8').matchAll(/^import (?!type )[^;]*?from '([^'.][^']*)'/gms)) {
      if (!m[1]!.startsWith('node:')) found.add(m[1]!);
    }
  }
  return [...found].sort();
}

function requirableUnderVercel(pkg: string): boolean {
  try {
    execFileSync(process.execPath, ['--no-experimental-require-module', '-e', `require(${JSON.stringify(pkg)})`], { cwd: root, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

describe('Vercel entry', () => {
  it('loads with import() every ES-module-only package the API requires', () => {
    const entry = readFileSync(join(root, 'api', 'index.js'), 'utf8');
    const esmOnly = packagesImported().filter((pkg) => !requirableUnderVercel(pkg));
    expect(esmOnly).toContain('@nestjs/core');
    const missing = esmOnly.filter((pkg) => !entry.includes(`['${pkg}', await import('${pkg}')]`));
    expect(missing).toEqual([]);
  }, 120_000);
});
