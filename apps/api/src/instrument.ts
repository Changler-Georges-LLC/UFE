import * as Sentry from '@sentry/nestjs';

// Loaded before anything else so Sentry can instrument the modules that follow.
if (process.env.SENTRY_DSN) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.NODE_ENV,
  });
}
