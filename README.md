# UFE — Unified Financial Ecosystem

A Dominican-first financial platform: one double-entry ledger, three kinds of space
(Personal, Hogar, Negocio). The build queue is
[`docs/UFE-Engineering-Delivery-Specification-v1.0.pdf`](docs/UFE-Engineering-Delivery-Specification-v1.0.pdf).

## Layout

| Path | What it is |
| --- | --- |
| `apps/api` | NestJS on Fastify, REST under `/v1`. PostgreSQL via Drizzle, Zod on every request. |
| `apps/worker` | BullMQ worker: sends email (Postmark, or Mailpit locally). |
| `apps/web` | Next.js 16 PWA. Own CSS, own `es` / `en` / `fr` text files (Spanish is the default). |
| `packages/shared` | Types shared by all three: queue names, job payloads, locales. |
| `tools/swc-register.cjs` | Runs the TypeScript sources directly in development. |

## Run everything

```bash
docker compose up --build
```

- Web: http://localhost:3000
- API: http://localhost:4000/v1/health
- Mailpit (catches every email): http://localhost:8025

## Checks

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm build
```

The API tests run against an in-process Postgres (PGlite) with the real migrations, so they
need neither Docker nor a database.

## Database changes

Edit `apps/api/src/db/schema.ts`, then:

```bash
pnpm db:generate -- --name <what-changed>
pnpm db:migrate
```

Rules the spec puts in the database (balanced entries, immutable postings, locked periods)
go in hand-written SQL migrations.

## App download links

The introduction page (`/`) offers each app. A link shows only once it is set on the web app;
until then that app says "Próximamente". Only https addresses (or site paths such as
`/descargas/UFE.dmg`) are accepted.

| Variable | What it points to |
|---|---|
| `UFE_DOWNLOAD_MAC` | The Mac `.dmg` (see `apps/desktop/README.md` to build it) |
| `UFE_DOWNLOAD_WINDOWS` | The Windows installer |
| `UFE_APP_STORE_URL` | The App Store listing |
| `UFE_GOOGLE_PLAY_URL` | The Google Play listing |

Phones can always install the web app from the browser (Add to Home Screen / Install app), which
needs the site served over https.
