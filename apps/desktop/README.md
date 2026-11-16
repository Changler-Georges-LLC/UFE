# UFE desktop shell (US-071)

The production web app in its own window, for the owner who works alone. It has no business logic
and no database: it loads the deployed web app unmodified (FR-141) and offers a few native
capabilities through `window.ufeNative` (FR-142) — each with a web fallback in `apps/web/lib/native.ts`.

- `src/main.ts` — the window, navigation locked to the app's origin, the adapter's handlers
- `src/preload.ts` — the adapter: `info`, `saveFile`, `signedOut`
- `src/policy.ts` — the rules, tested without Electron

```bash
pnpm --filter @ufe/desktop dev          # against http://localhost:3000
UFE_URL=https://app.example pnpm --filter @ufe/desktop start
```

`build` runs `scripts/gate.mjs` first: a failing web test or build refuses the shell build (FR-146).
Signing out clears the shell's cookies, storage and cache (AC-13.6).
