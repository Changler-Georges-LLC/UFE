# UFE desktop shell (US-071)

The production web app in its own window, for the owner who works alone. It has no business logic
and no database: it loads the deployed web app unmodified (FR-141) and offers a few native
capabilities through `window.ufeNative` (FR-142) — each with a web fallback in `apps/web/lib/native.ts`.

- `src/main.ts` — the window, navigation locked to the app's origin, the adapter's handlers
- `src/preload.ts` — the adapter: `info`, `saveFile`, `signedOut`
- `src/policy.ts` — the rules, tested without Electron

```bash
pnpm --filter @ufe/desktop dev          # against http://localhost:3000
UFE_URL=https://www.ufefinancial.com pnpm --filter @ufe/desktop start
```

`build` runs `scripts/gate.mjs` first: a failing web test or build refuses the shell build (FR-146).

To make a Mac installer (`.dmg`) from the build, without a packaging tool:

```bash
pnpm --filter @ufe/desktop build
pnpm --filter @ufe/desktop package:mac      # production: https://www.ufefinancial.com
apps/desktop/scripts/package-mac.sh http://localhost:3000   # a build that tests the local app
```

The production address is `https://www.ufefinancial.com`, with `www`: the bare `ufefinancial.com`
redirects there, and the window keeps only the exact origin it opened, so a build pointed at the bare
domain would send every page to the browser.

The address is written into the bundle as `ufe-url.txt`, which a packaged app reads when `UFE_URL` is
not set; it must be https, or localhost. The result lands in `apps/desktop/release/` (not committed)
and is ad-hoc signed only: without an Apple Developer ID, another Mac asks before opening it.

For Windows (64-bit), also from a Mac:

```bash
pnpm --filter @ufe/desktop package:windows  # production
```

It downloads Electron's Windows runtime for the installed version from Electron's GitHub release once
(kept in `release/cache/`), refuses it unless it matches the release's SHA-256 list, and writes
`release/UFE-<version>-windows-x64.zip`: a `UFE` folder whose `UFE.exe` starts the app. It is not an
installer and is not code-signed, so SmartScreen asks first ("More info" → "Run anyway"), and the .exe
keeps Electron's icon. A localhost build only works on the computer running the local app.
Signing out clears the shell's cookies, storage and cache (AC-13.6).

To release: build both, then publish them as a GitHub release tagged `desktop-YYYY-MM-DD`, with the
assets renamed `UFE-mac.dmg` and `UFE-windows-x64.zip`. The site's `UFE_DOWNLOAD_MAC` and
`UFE_DOWNLOAD_WINDOWS` point at `releases/latest/download/<name>`, so the newest release is what it
offers, with no change to the site.
