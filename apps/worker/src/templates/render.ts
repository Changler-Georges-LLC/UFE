import type { EmailJob } from '@ufe/shared';
import { MESSAGES } from './messages';

export interface RenderedEmail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** Dates in emails are shown in Dominican time, whatever the reader's language. */
const TIME_ZONE = 'America/Santo_Domingo';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function layout(paragraphs: string[], button: { label: string; url: string }, footer: string[]): string {
  const p = (text: string) =>
    `<p style="margin:0 0 16px;font:15px/1.5 Inter,Arial,sans-serif;color:#0E1A2B">${escapeHtml(text)}</p>`;
  const small = (text: string) =>
    `<p style="margin:0 0 8px;font:13px/1.5 Inter,Arial,sans-serif;color:#5A6474">${escapeHtml(text)}</p>`;
  return [
    '<!doctype html><html><body style="margin:0;padding:32px 16px;background:#F3F4EF">',
    '<div style="max-width:520px;margin:0 auto;background:#FFFFFF;border-radius:20px;padding:32px">',
    '<p style="margin:0 0 24px;font:800 22px Arial,sans-serif;color:#0E1A2B">UFE</p>',
    ...paragraphs.map(p),
    `<p style="margin:24px 0"><a href="${escapeHtml(button.url)}" style="display:inline-block;background:#2346D8;color:#FFFFFF;text-decoration:none;font:600 15px Inter,Arial,sans-serif;padding:14px 22px;border-radius:12px">${escapeHtml(button.label)}</a></p>`,
    ...footer.map(small),
    '</div></body></html>',
  ].join('');
}

export function renderEmail(job: EmailJob): RenderedEmail {
  const m = MESSAGES[job.locale];

  switch (job.kind) {
    case 'verify-email': {
      const when = new Intl.DateTimeFormat(m.intlLocale, {
        dateStyle: 'long',
        timeStyle: 'short',
        timeZone: TIME_ZONE,
      }).format(new Date(job.expiresAt));
      const v = m.verify;
      return {
        to: job.to,
        subject: v.subject,
        text: [v.greeting, '', v.body, '', `${v.button}: ${job.verifyUrl}`, '', v.expires(when), v.ignore, '', m.signature].join('\n'),
        html: layout([v.greeting, v.body], { label: v.button, url: job.verifyUrl }, [v.expires(when), v.ignore, m.signature]),
      };
    }
    case 'already-registered': {
      const a = m.alreadyRegistered;
      return {
        to: job.to,
        subject: a.subject,
        text: [a.body, '', `${a.button}: ${job.signInUrl}`, '', a.ignore, '', m.signature].join('\n'),
        html: layout([a.body], { label: a.button, url: job.signInUrl }, [a.ignore, m.signature]),
      };
    }
  }
}
