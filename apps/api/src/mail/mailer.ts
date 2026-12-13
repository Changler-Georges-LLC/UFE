import { Logger, Module } from '@nestjs/common';
import { EmailJob } from '@ufe/shared';
import { ENV, Env } from '../config/env';
import { RenderedEmail, renderEmail } from './templates/render';

/** Sends one email. Services hand it the job; the template is rendered here. */
export abstract class Mailer {
  private readonly runLogger = new Logger('Mail');

  abstract send(job: EmailJob): Promise<void>;

  /**
   * For runs that email many people (the daily reminders, trial notices, digests): one refused or failed
   * send is logged and skipped, so it never stops the emails to everyone after it. The address stays out
   * of the log. Returns whether it was sent.
   */
  async trySend(job: EmailJob): Promise<boolean> {
    try {
      await this.send(job);
      return true;
    } catch (err) {
      this.runLogger.error(`a ${job.kind} email was not sent: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }
}

const RESEND_URL = 'https://api.resend.com/emails';
const ATTEMPTS = 3;

/** Resend in staging and production. A rate limit or a server error is retried twice, then thrown. */
export class ResendMailer extends Mailer {
  constructor(
    private readonly apiKey: string,
    private readonly from: string,
  ) {
    super();
  }

  async send(job: EmailJob): Promise<void> {
    const email = renderEmail(job);
    for (let attempt = 1; ; attempt++) {
      const res = await fetch(RESEND_URL, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({ from: this.from, to: [email.to], subject: email.subject, text: email.text, html: email.html, ...(email.replyTo ? { reply_to: email.replyTo } : {}) }),
      });
      if (res.ok) return;
      const retryable = res.status === 429 || res.status >= 500;
      if (!retryable || attempt === ATTEMPTS) {
        // The address stays out of the error; the kind is enough to find the cause.
        throw new Error(`Resend refused a ${job.kind} email: HTTP ${res.status} ${await res.text().catch(() => '')}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt));
    }
  }
}

/** Development without a Resend key: the email is printed, so its links can be opened from the terminal. */
export class LogMailer extends Mailer {
  private readonly logger = new Logger('Mail');

  async send(job: EmailJob): Promise<void> {
    const email: RenderedEmail = renderEmail(job);
    this.logger.log(`to ${email.to}${email.replyTo ? ` (reply to ${email.replyTo})` : ''}: ${email.subject}\n${email.text}`);
  }
}

@Module({
  providers: [
    {
      provide: Mailer,
      inject: [ENV],
      useFactory: (env: Env): Mailer => (env.RESEND_API_KEY ? new ResendMailer(env.RESEND_API_KEY, env.MAIL_FROM) : new LogMailer()),
    },
  ],
  exports: [Mailer],
})
export class MailModule {}
