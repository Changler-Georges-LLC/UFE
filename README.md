# UFE — Unified Financial Ecosystem

A Dominican-first financial platform: one double-entry ledger, three kinds of space
(Personal, Hogar, Negocio). The build queue is
[`docs/UFE-Engineering-Delivery-Specification-v1.0.pdf`](docs/UFE-Engineering-Delivery-Specification-v1.0.pdf).

## Layout

| Path | What it is |
| --- | --- |
| `apps/api` | NestJS on Fastify, REST under `/v1`. PostgreSQL via Drizzle, Zod on every request. Sends email through Resend. Runs on Vercel as one function. |
| `apps/web` | Next.js 16 PWA. Own CSS, own `es` / `en` / `fr` text files (Spanish is the default). Runs on Vercel. |
| `apps/desktop` | The Electron shell around the production web app. |
| `packages/shared` | Types shared by the apps: email payloads, locales, plans. |
| `tools/swc-register.cjs` | Runs the TypeScript sources directly in development. |

## Stack

- **Vercel** hosts two projects from this repository: the web app (`apps/web`) and the API (`apps/api`).
  The browser only talks to the web app; it forwards `/v1` to the API, so the session cookie stays on one origin.
- **Supabase** provides the Postgres database. The API connects through the session pooler.
- **Resend** sends every email.
- **Vercel Cron** calls `GET /v1/internal/cron/daily` once a day at 07:00 Dominican time: coming-due reminders,
  trial reminders, charges, digests, deletions whose delay has passed, connection reads, and e-CF issued in
  contingency sent again.

## Run it locally

Needs Node 24 and pnpm (`corepack enable`).

```bash
pnpm install
```

```bash
docker compose up -d
```

That starts a local Postgres; a free Supabase project works as well. Copy `.env.example` to `apps/api/.env`
and set `API_URL=http://localhost:4000` in `apps/web/.env.local`. Without `RESEND_API_KEY`, emails are printed
in the API's log, verification links included.

```bash
pnpm db:migrate
```

```bash
pnpm dev
```

- Web: http://localhost:3000
- API: http://localhost:4000/v1/health

## Checks

```bash
pnpm typecheck
```

```bash
pnpm test
```

```bash
pnpm build
```

The API tests run against an in-process Postgres (PGlite) with the real migrations, so they
need neither Docker nor a database.

## Deploy

### 1. Supabase

1. Create a project. In **Project Settings > Data API**, turn the Data API off: UFE never uses it, and
   migration 0087 already removes its roles' access to the schema.
2. Copy the **session pooler** connection string (port 5432). Do not use the transaction pooler (port 6543):
   the API sets who is asking on its connection for each request, which transaction mode does not keep.
   Leave any `?sslmode=` off the string.
3. Download the CA certificate from **Project Settings > Database > SSL**.
4. Apply the migrations from your machine:

```bash
DATABASE_URL='postgres://...pooler.supabase.com:5432/postgres' DATABASE_CA_CERT="$(cat prod-ca-2021.crt)" pnpm db:migrate
```

### 2. Resend

Verify your domain, then create an API key. Without a verified domain Resend only delivers to your own address.

### 3. Vercel: the API project

Import the repository with **Root Directory** `apps/api`. `apps/api/vercel.json` sets the build and the cron.
Environment variables:

| Name | Value |
| --- | --- |
| `NODE_ENV` | `production` |
| `DATABASE_URL` | the session pooler string |
| `DATABASE_CA_CERT` | the certificate's contents |
| `DATABASE_POOL_MAX` | `3` |
| `WEB_URL` | the web project's URL, e.g. `https://ufe.vercel.app` |
| `RESEND_API_KEY` | from Resend |
| `MAIL_FROM` | e.g. `UFE <no-reply@your-domain>` |
| `CRON_SECRET` | a random string of 16+ characters; Vercel Cron sends it, and it guards every `/v1/internal` route |
| `ENABLE_EXPERIMENTAL_COREPACK` | `1`, so Vercel uses the pnpm version in `package.json` |
| `FEEDBACK_EMAIL` | the inbox that receives what people send from **Enviar comentarios**; without it, feedback is only kept in the database |
| `ANTHROPIC_API_KEY`, `SENTRY_DSN` | optional |

### 4. Vercel: the web project

Import the same repository again with **Root Directory** `apps/web`. Environment variables: `API_URL`
(the API project's URL) and `ENABLE_EXPERIMENTAL_COREPACK=1`.

### What the free plans mean

- Vercel's Hobby plan is for non-commercial use. Once UFE charges customers, the projects need Pro.
- Vercel refuses request bodies over 4.5 MB, so documents are limited to 4 MB, and restoring an export
  larger than that is refused until restores upload straight to storage.
- Hobby crons run once a day, at some point within the scheduled hour.
- Supabase's free plan has a 500 MB database (documents are stored in it), pauses after a week with no
  activity, and has no backups.
- Resend's free plan sends 3,000 emails a month, 100 a day.

## Database changes

Edit `apps/api/src/db/schema.ts`, then:

```bash
pnpm db:generate -- --name <what-changed>
```

```bash
pnpm db:migrate
```

Rules the spec puts in the database (balanced entries, immutable postings, locked periods)
go in hand-written SQL migrations.

## App download links

The introduction page (`/`) offers each app. A link shows only once it is set on the web app;
until then Mac and Windows say "Próximamente". The phone cards explain installing from the browser
and show a store button only if a store link is set (nothing otherwise). Only https addresses (or site paths such as
`/descargas/UFE.dmg`) are accepted.

| Variable | What it points to |
|---|---|
| `UFE_DOWNLOAD_MAC` | The Mac `.dmg` (see `apps/desktop/README.md` to build it) |
| `UFE_DOWNLOAD_WINDOWS` | The Windows `.zip` (see `apps/desktop/README.md` to build it) |
| `UFE_APP_STORE_URL` | The App Store listing |
| `UFE_GOOGLE_PLAY_URL` | The Google Play listing |

Phones can always install the web app from the browser (Add to Home Screen / Install app), which
needs the site served over https.
