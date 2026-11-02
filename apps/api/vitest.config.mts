import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// SWC compiles the Nest decorators and their design-time metadata, which esbuild drops.
export default defineConfig({
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: {
    include: ['test/**/*.test.ts'],
    globalSetup: ['test/global-setup.ts'],
    // Every test builds its own app and database, so test files can share a worker's module cache.
    isolate: false,
    // Measured: beyond half the cores the in-process Postgres instances contend and the suite gets slower.
    maxWorkers: '50%',
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
