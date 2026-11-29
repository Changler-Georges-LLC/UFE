// Vercel's entry point: the compiled API (`pnpm build` writes dist/) serving every path.
//
// Vercel starts functions with `--no-experimental-require-module`, so CommonJS cannot require() an
// ES-module-only package there, and NestJS 12 ships only as ES modules. The compiled API is CommonJS.
// So the ES-module-only packages it uses are loaded here with import(), which Vercel allows, and handed
// to the API when it require()s them: the same module objects Node's own require(esm) gives elsewhere.
// test/vercel-entry.test.ts checks this list, so a new ES-module-only import fails CI, not production.
const Module = require('node:module');

async function load() {
  // Literal specifiers, so Vercel's file tracing includes each package in the function.
  const esmOnly = new Map([
    ['@nestjs/common', await import('@nestjs/common')],
    ['@nestjs/core', await import('@nestjs/core')],
    ['@nestjs/platform-fastify', await import('@nestjs/platform-fastify')],
    ['nestjs-zod', await import('nestjs-zod')],
  ]);
  const previous = Module._load;
  Module._load = function load(request, ...rest) {
    return esmOnly.has(request) ? esmOnly.get(request) : previous.call(this, request, ...rest);
  };
  return require('../dist/serverless.js').handler;
}

let ready;
module.exports = async function handler(req, res) {
  ready ??= load().catch((err) => {
    ready = undefined;
    throw err;
  });
  return (await ready)(req, res);
};
