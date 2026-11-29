import { createTransport } from 'nodemailer';
import { ServerClient } from 'postmark';
import type { Env } from './env';
import type { RenderedEmail } from './templates/render';

export interface Mailer {
  send(email: RenderedEmail): Promise<void>;
}

/** Postmark in staging and production. */
class PostmarkMailer implements Mailer {
  private readonly client: ServerClient;

  constructor(token: string, private readonly from: string, private readonly stream: string) {
    this.client = new ServerClient(token);
  }

  async send(email: RenderedEmail): Promise<void> {
    await this.client.sendEmail({
      From: this.from,
      To: email.to,
      Subject: email.subject,
      TextBody: email.text,
      HtmlBody: email.html,
      MessageStream: this.stream,
      ...(email.replyTo ? { ReplyTo: email.replyTo } : {}),
    });
  }
}

/** Plain SMTP; locally this is Mailpit, which catches everything. */
class SmtpMailer implements Mailer {
  private readonly transport;

  constructor(url: string, private readonly from: string) {
    this.transport = createTransport(url);
  }

  async send(email: RenderedEmail): Promise<void> {
    await this.transport.sendMail({
      from: this.from,
      to: email.to,
      subject: email.subject,
      text: email.text,
      html: email.html,
      ...(email.replyTo ? { replyTo: email.replyTo } : {}),
    });
  }
}

export function createMailer(env: Env): Mailer {
  return env.POSTMARK_SERVER_TOKEN
    ? new PostmarkMailer(env.POSTMARK_SERVER_TOKEN, env.MAIL_FROM, env.POSTMARK_MESSAGE_STREAM)
    : new SmtpMailer(env.SMTP_URL, env.MAIL_FROM);
}
