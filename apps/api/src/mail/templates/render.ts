import { type EmailJob, NOTIFICATION_CATEGORIES } from '@ufe/shared';
import { MESSAGES } from './messages';

export interface RenderedEmail {
  to: string;
  subject: string;
  text: string;
  html: string;
  /** Where a reply goes, when not to the sender address (feedback, when the person said they may be contacted). */
  replyTo?: string;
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

function layout(paragraphs: string[], button: { label: string; url: string } | null, footer: string[]): string {
  const p = (text: string) =>
    `<p style="margin:0 0 16px;font:15px/1.5 Inter,Arial,sans-serif;color:#0E1A2B">${escapeHtml(text)}</p>`;
  const small = (text: string) =>
    `<p style="margin:0 0 8px;font:13px/1.5 Inter,Arial,sans-serif;color:#5A6474">${escapeHtml(text)}</p>`;
  return [
    '<!doctype html><html><body style="margin:0;padding:32px 16px;background:#F3F4EF">',
    '<div style="max-width:520px;margin:0 auto;background:#FFFFFF;border-radius:20px;padding:32px">',
    '<p style="margin:0 0 24px;font:800 22px Arial,sans-serif;color:#0E1A2B">UFE</p>',
    ...paragraphs.map(p),
    button &&
      `<p style="margin:24px 0"><a href="${escapeHtml(button.url)}" style="display:inline-block;background:#2346D8;color:#FFFFFF;text-decoration:none;font:600 15px Inter,Arial,sans-serif;padding:14px 22px;border-radius:12px">${escapeHtml(button.label)}</a></p>`,
    ...footer.map(small),
    '</div></body></html>',
  ]
    .filter(Boolean)
    .join('');
}

/** Minor units as money in the reader's language, exactly: Intl takes the decimal string, so no float rounding. */
function formatMoney(intlLocale: string, minor: string, currency: string): string {
  const exponent = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
  const negative = minor.startsWith('-');
  const digits = (negative ? minor.slice(1) : minor).padStart(exponent + 1, '0');
  const decimal = exponent ? `${negative ? '-' : ''}${digits.slice(0, -exponent) || '0'}.${digits.slice(-exponent)}` : `${negative ? '-' : ''}${digits}`;
  return new Intl.NumberFormat(intlLocale, {
    style: 'currency',
    currency,
    minimumFractionDigits: exponent,
    maximumFractionDigits: exponent,
  }).format(decimal as unknown as number);
}

function formatWhen(intlLocale: string, iso: string): string {
  return new Intl.DateTimeFormat(intlLocale, { dateStyle: 'long', timeStyle: 'short', timeZone: TIME_ZONE }).format(
    new Date(iso),
  );
}

export function renderEmail(job: EmailJob): RenderedEmail {
  const m = MESSAGES[job.locale];

  switch (job.kind) {
    case 'verify-email': {
      const when = formatWhen(m.intlLocale, job.expiresAt);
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
    case 'password-reset': {
      const r = m.passwordReset;
      const when = formatWhen(m.intlLocale, job.expiresAt);
      return {
        to: job.to,
        subject: r.subject,
        text: [r.body, '', `${r.button}: ${job.resetUrl}`, '', r.expires(when), r.ignore, '', m.signature].join('\n'),
        html: layout([r.body], { label: r.button, url: job.resetUrl }, [r.expires(when), r.ignore, m.signature]),
      };
    }
    case 'space-invitation': {
      const inv = m.invitation;
      const body = inv.body(job.inviterEmail, inv.kinds[job.spaceKind], job.spaceName, inv.roles[job.role]);
      const expires = inv.expires(formatWhen(m.intlLocale, job.expiresAt));
      return {
        to: job.to,
        subject: inv.subject(job.spaceName),
        text: [body, inv.nothingYet, '', `${inv.button}: ${job.acceptUrl}`, '', expires, inv.ignore, '', m.signature].join('\n'),
        html: layout([body, inv.nothingYet], { label: inv.button, url: job.acceptUrl }, [expires, inv.ignore, m.signature]),
      };
    }
    case 'obligations-due': {
      const d = m.obligationsDue;
      const money = (minor: string) => formatMoney(m.intlLocale, minor, job.currency);
      const day = (iso: string) =>
        new Intl.DateTimeFormat(m.intlLocale, { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
      const lines = job.items.map((i) => {
        const when = i.when === 'today' ? d.when.today : i.when === 'late' ? d.when.late(day(i.dueOn)) : d.when.soon(day(i.dueOn));
        return `• ${i.label}: ${money(i.amountMinor)} — ${when}`;
      });
      const total = d.total(money(job.totalMinor));
      return {
        to: job.to,
        subject: d.subject(job.items.length, job.spaceLabel),
        text: [d.intro(job.spaceLabel), '', ...lines, '', total, '', `${d.button}: ${job.url}`, '', d.why, `${d.stop} ${job.preferencesUrl}`, '', m.signature].join('\n'),
        html: layout([d.intro(job.spaceLabel), ...lines, total], { label: d.button, url: job.url }, [d.why, `${d.stop} ${job.preferencesUrl}`, m.signature]),
      };
    }
    case 'documents-expiring': {
      const d = m.documentsExpiring;
      const day = (iso: string) =>
        new Intl.DateTimeFormat(m.intlLocale, { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
      const lines = job.items.map((i) => {
        const when = i.when === 'today' ? d.when.today : i.when === 'late' ? d.when.late(day(i.expiresOn)) : d.when.soon(day(i.expiresOn));
        return `• ${i.label} ${d.on(i.target)} — ${when}`;
      });
      return {
        to: job.to,
        subject: d.subject(job.items.length, job.spaceLabel),
        text: [d.intro(job.spaceLabel), '', ...lines, '', `${d.button}: ${job.url}`, '', d.why, `${d.stop} ${job.preferencesUrl}`, '', m.signature].join('\n'),
        html: layout([d.intro(job.spaceLabel), ...lines], { label: d.button, url: job.url }, [d.why, `${d.stop} ${job.preferencesUrl}`, m.signature]),
      };
    }
    case 'notifications-digest': {
      const d = m.digest;
      const week = new Intl.DateTimeFormat(m.intlLocale, { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${job.weekOf}T00:00:00Z`));
      const total = job.groups.reduce((s, g) => s + Object.values(g.counts).reduce((a, n) => a + (n ?? 0), 0), 0);
      const lines = job.groups.map((g) => {
        const parts = NOTIFICATION_CATEGORIES.filter((c) => g.counts[c]).map((c) => d.categories[c](g.counts[c]!));
        return `• ${g.spaceLabel || d.yours}: ${parts.join(', ')}`;
      });
      return {
        to: job.to,
        subject: d.subject(total),
        text: [d.intro(week), '', ...lines, '', `${d.button}: ${job.url}`, '', d.why, `${d.stop} ${job.preferencesUrl}`, '', m.signature].join('\n'),
        html: layout([d.intro(week), ...lines], { label: d.button, url: job.url }, [d.why, `${d.stop} ${job.preferencesUrl}`, m.signature]),
      };
    }
    case 'feedback-received': {
      const f = m.feedbackReceived;
      const lines = [
        f.from(job.fromEmail),
        f.category(f.categories[job.category]),
        job.page ? f.page(job.page) : f.noPage,
        f.language(job.senderLocale),
        f.sent(formatWhen(m.intlLocale, job.sentAt)),
        job.contactAllowed ? f.contact : f.noContact,
      ];
      return {
        to: job.to,
        subject: f.subject(f.categories[job.category]),
        text: [f.intro, '', job.message, '', ...lines].join('\n'),
        html: layout([f.intro, job.message], null, lines),
        ...(job.contactAllowed ? { replyTo: job.fromEmail } : {}),
      };
    }
    case 'password-changed': {
      const c = m.passwordChanged;
      const body = c.body(formatWhen(m.intlLocale, job.changedAt));
      return {
        to: job.to,
        subject: c.subject,
        text: [body, '', c.notYou, `${c.button}: ${job.forgotUrl}`, '', m.signature].join('\n'),
        html: layout([body, c.notYou], { label: c.button, url: job.forgotUrl }, [m.signature]),
      };
    }
    case 'trial-ending': {
      const t = m.trialEnding;
      const plan = t.plans[job.plan];
      const body = t.body(plan, job.spaceLabel, formatWhen(m.intlLocale, job.endsAt));
      return {
        to: job.to,
        subject: t.subject(plan, job.spaceLabel),
        text: [body, '', t.after, '', `${t.button}: ${job.url}`, '', m.signature].join('\n'),
        html: layout([body, t.after], { label: t.button, url: job.url }, [m.signature]),
      };
    }
    case 'account-deletion-scheduled': {
      const d = m.deletionScheduled;
      const body = d.body(formatWhen(m.intlLocale, job.scheduledFor));
      return {
        to: job.to,
        subject: d.subject,
        text: [body, '', d.cancel, `${d.button}: ${job.cancelUrl}`, '', d.notYou, '', m.signature].join('\n'),
        html: layout([body, d.cancel], { label: d.button, url: job.cancelUrl }, [d.notYou, m.signature]),
      };
    }
    case 'account-deleted': {
      const d = m.accountDeleted;
      const body = d.body(formatWhen(m.intlLocale, job.deletedAt));
      const kept = job.retained.map((k) => `• ${d.retained[k]}`);
      return {
        to: job.to,
        subject: d.subject,
        text: [body, '', d.retainedIntro(job.retentionYears), ...kept, '', d.goodbye, '', m.signature].join('\n'),
        html: layout([body, d.retainedIntro(job.retentionYears), ...kept], null, [d.goodbye, m.signature]),
      };
    }
  }
}
