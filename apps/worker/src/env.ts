import { z } from 'zod';

const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    REDIS_URL: z.url(),
    MAIL_FROM: z.string().min(3).default('UFE <no-reply@ufe.do>'),
    /** Set in staging and production. Without it, mail goes to SMTP (Mailpit locally). */
    POSTMARK_SERVER_TOKEN: z.string().optional(),
    POSTMARK_MESSAGE_STREAM: z.string().default('outbound'),
    SMTP_URL: z.url().default('smtp://localhost:1025'),
    SENTRY_DSN: z.string().optional(),
    /** US-027: where the API is and the token its internal routes expect. Without both, no reminders run. */
    API_URL: z.url().optional(),
    INTERNAL_TOKEN: z.string().min(16).optional(),
    /** When the daily reminder run happens, in Dominican time. */
    REMINDER_CRON: z.string().default('0 7 * * *'),
  })
  .refine((env) => env.NODE_ENV !== 'production' || env.POSTMARK_SERVER_TOKEN, {
    message: 'POSTMARK_SERVER_TOKEN is required in production',
    path: ['POSTMARK_SERVER_TOKEN'],
  });

export type Env = z.infer<typeof EnvSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment:\n${problems}`);
  }
  return parsed.data;
}
