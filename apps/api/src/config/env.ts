import { z } from 'zod';

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z.url(),
  /**
   * Connections each API instance may hold. On Vercel every instance has its own pool, so keep it small:
   * Supabase's session pooler allows only a few dozen clients on the free plan.
   */
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(50).default(10),
  /** Supabase's CA certificate (PEM). When set, the connection is TLS and the server's certificate is verified. */
  DATABASE_CA_CERT: z.string().optional(),
  /** Without a key, emails are printed to the log instead of sent (development). */
  RESEND_API_KEY: z.string().optional(),
  MAIL_FROM: z.string().min(3).default('UFE <no-reply@ufe.do>'),
  /** Public origin of the web app; links in emails point here. */
  WEB_URL: z.url(),
  /**
   * Other addresses the same web app is served from, comma-separated (e.g. the old address during a domain
   * move). Requests from them pass the origin check; links in emails still point at WEB_URL.
   */
  WEB_ALIASES: z
    .string()
    .optional()
    .transform((v) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean))
    .pipe(z.array(z.url())),
  EMAIL_VERIFICATION_TTL_HOURS: z.coerce.number().int().positive().default(24),
  /** FR-002: fixed session lifetime; it does not slide with activity. */
  SESSION_TTL_DAYS: z.coerce.number().int().positive().default(30),
  /** FR-003: reset links are short-lived. */
  PASSWORD_RESET_TTL_MINUTES: z.coerce.number().int().positive().default(60),
  /** AC-01.3: failed sign-ins allowed per email inside the window before refusing. */
  SIGN_IN_MAX_FAILURES: z.coerce.number().int().positive().default(5),
  SIGN_IN_MAX_FAILURES_PER_IP: z.coerce.number().int().positive().default(20),
  SIGN_IN_WINDOW_MINUTES: z.coerce.number().int().positive().default(15),
  PASSWORD_RESET_MAX_PER_EMAIL: z.coerce.number().int().positive().default(3),
  PASSWORD_RESET_MAX_PER_IP: z.coerce.number().int().positive().default(10),
  PASSWORD_RESET_WINDOW_MINUTES: z.coerce.number().int().positive().default(60),
  /** FR-007: how long an invitation can be accepted. */
  INVITATION_TTL_DAYS: z.coerce.number().int().positive().default(7),
  SENTRY_DSN: z.string().optional(),
  /**
   * US-027: the shared secret internal routes expect, from the daily cron or an operator. Without it, those
   * routes do not exist. On Vercel it is CRON_SECRET, the value Vercel Cron sends as a bearer token.
   */
  INTERNAL_TOKEN: z.string().min(16).optional(),
  /** Where people's feedback is emailed: the team's inbox. Without it, feedback is kept and read through the internal route. */
  FEEDBACK_EMAIL: z.email().optional(),
  /** US-068 / FR-137: days between asking for an account deletion and carrying it out. */
  DELETION_DELAY_DAYS: z.coerce.number().int().min(1).max(90).default(14),
  /**
   * US-076: who charges cards. 'fake' never moves money (development, tests); 'none' refuses to take a
   * card at all. A real processor is added as its own value when one is chosen.
   */
  PAYMENT_PROVIDER: z.enum(['none', 'fake']).optional(),
  /** E22: where facts may be connected from. 'fake' is a pretend bank (development, tests); 'none' until a provider agreement exists (B-04). */
  CONNECTION_PROVIDERS: z.enum(['none', 'fake']).optional(),
  /** E19: who signs and sends e-CF. 'fake' is a stand-in that reaches no one (development, tests); 'none' until a partner is contracted (B-02). */
  ECF_PARTNER: z.enum(['none', 'fake']).optional(),
  /** How many days ahead "coming due" looks. */
  // E32: the assistant's model. Claude when a key is set; a scripted fake in tests; otherwise none, and the
  // assistant says it is unavailable rather than guessing.
  ASSISTANT_PROVIDER: z.enum(['claude', 'fake', 'none']).optional(),
  ANTHROPIC_API_KEY: z
    .string()
    .optional()
    .transform((v) => (v ? v : undefined)),
  /** US-096 / FR-205: how far an accepted e-CF may differ from its sale's posted revenue and still match, in minor units. */
  ECF_RECONCILIATION_TOLERANCE_MINOR: z.coerce.number().int().min(0).max(10_000).default(0),
  REMINDER_DAYS_AHEAD: z.coerce.number().int().min(0).max(30).default(3),
});

const ProductionReady = EnvSchema.refine((env) => env.NODE_ENV !== 'production' || env.RESEND_API_KEY, {
  message: 'RESEND_API_KEY is required in production',
  path: ['RESEND_API_KEY'],
});

export type Env = z.infer<typeof EnvSchema>;

/** Injection token for the validated environment. */
export const ENV = Symbol('ENV');

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = ProductionReady.safeParse({ ...source, INTERNAL_TOKEN: source.INTERNAL_TOKEN || source.CRON_SECRET || undefined });
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment:\n${problems}`);
  }
  return parsed.data;
}
