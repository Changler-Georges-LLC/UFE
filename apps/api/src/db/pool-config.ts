import type { PoolConfig } from 'pg';

/**
 * Connection settings shared by the API and the migration script. With Supabase's CA certificate the
 * connection is TLS and the server is verified; without it, whatever the URL says (plain locally).
 */
export function poolConfig(connectionString: string, caCert: string | undefined, max?: number): PoolConfig {
  return {
    connectionString,
    // The application name shows in Postgres logs, so a refused ledger change says who tried.
    application_name: 'ufe-api',
    ...(caCert ? { ssl: { ca: caCert.replace(/\\n/g, '\n'), rejectUnauthorized: true } } : {}),
    ...(max ? { max } : {}),
    // A serverless instance can sit frozen between requests; let idle clients go rather than hold pooler slots.
    idleTimeoutMillis: 10_000,
  };
}
