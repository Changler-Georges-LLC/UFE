// Vercel's entry point: the compiled API (`pnpm build` writes dist/) serving every path.
module.exports = require('../dist/serverless.js').handler;
