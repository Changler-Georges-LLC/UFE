import { formatTaxId } from '@ufe/shared';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { RecomputeButton } from '@/components/PayrollForms';
import { format, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import type { Figures, PayslipDetail, RuleState } from '@/lib/payroll';
import { signedMinor } from '@/lib/rules';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
  permissions: { canPost: boolean };
}

const ROWS: { key: keyof Figures; label: 'gross' | 'sfs' | 'afp' | 'isr' | 'net' }[] = [
  { key: 'grossMinor', label: 'gross' },
  { key: 'sfsEmployeeMinor', label: 'sfs' },
  { key: 'afpEmployeeMinor', label: 'afp' },
  { key: 'isrMinor', label: 'isr' },
  { key: 'netMinor', label: 'net' },
];

/**
 * E20 / US-098 / FR-211, AC-20.2: what produced a person's pay — every figure, the rule versions it was worked
 * out with, and, told apart, the versions that apply to that date today and what they would change.
 */
export default async function PayslipPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale].payroll;
  const t = m.slipPage;
  const [detail, res] = await Promise.all([apiGet<SpaceDetail>(`/v1/spaces/${spaceId}`), apiGet<{ payslip: PayslipDetail }>(`/v1/spaces/${spaceId}/payroll-payslips/${id}`)]);
  if (!detail.ok) redirect('/inicio');
  if (!res.ok) notFound();
  const p = res.data.payslip;
  const money = (minor: string) => formatMinor(minor, 'DOP', locale);
  const tag = locale === 'es' ? 'es-DO' : locale;
  const day = (iso: string) => new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso.slice(0, 10)}T00:00:00Z`));
  const month = new Intl.DateTimeFormat(tag, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${p.run.period}-01T00:00:00Z`));
  const ruleLine = (r: RuleState) => (
    <li key={r.id}>
      <Link href={`/reglas/${r.id}`}>{format(t.paidWith, { title: r.title, version: String(r.version) })}</Link>
      {r.standing === 'superseded' && <span className="hint-text block">{t.superseded}</span>}
      {!r.signed && <span className="hint-text block">{t.unsigned}</span>}
    </li>
  );
  const figures = (f: Figures, difference?: Record<string, string>) => (
    <dl className="payslip-sum payslip-totals">
      {ROWS.map((r) => (
        <div key={r.key} className={r.label === 'net' ? 'payslip-net' : undefined}>
          <dt>{t.figures[r.label]}</dt>
          <dd className="num">{difference && difference[r.key] !== '0' ? format(t.diff, { amount: money(f[r.key]), diff: signedMinor(difference[r.key] ?? '0', locale) }) : money(f[r.key])}</dd>
        </div>
      ))}
      <div>
        <dt>{t.figures.employer}</dt>
        <dd className="num">{money((BigInt(f.sfsEmployerMinor) + BigInt(f.afpEmployerMinor)).toString())}</dd>
      </div>
      <div>
        <dt>{t.figures.cost}</dt>
        <dd className="num">{money(f.employerCostMinor)}</dd>
      </div>
    </dl>
  );
  const unavailable = p.today.status === 'unavailable' ? ((t.unavailable as Record<string, string>)[p.today.code] ?? t.unavailable.generic) : null;

  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/nomina" className="back-link">
          {t.back}
        </Link>
        <h1>{format(t.title, { name: p.employee.name })}</h1>
        <p className="hint-text">
          {p.run.part ? format(t.periodPart, { period: month, part: String(p.run.part) }) : format(t.period, { period: month })} · {format(t.payDate, { date: day(p.run.payDate) })}
          {p.employee.taxId ? ` · ${formatTaxId(p.employee.taxId)}` : ''}
        </p>
        <p className="hint-text">{format(t.salary, { amount: money(p.monthlySalaryMinor) })}</p>
        {p.run.status === 'draft' && <p className="notice notice-info">{t.draft}</p>}
      </div>

      <section className="card wide-card" aria-labelledby="slip-figures">
        <h2 id="slip-figures" className="visually-hidden">
          {format(t.title, { name: p.employee.name })}
        </h2>
        {figures(p.figures)}
      </section>

      {/* AC-20.2: the version paid with and the version that applies today, never mixed. */}
      <section className="card wide-card" aria-labelledby="slip-paid">
        <h2 id="slip-paid">{t.paidTitle}</h2>
        <ul className="stack">{[p.paid.tss, p.paid.isr].map(ruleLine)}</ul>
      </section>

      <section className="card wide-card" aria-labelledby="slip-today">
        <h2 id="slip-today">{t.todayTitle}</h2>
        {p.today.status === 'same' && <p>{t.same}</p>}
        {unavailable && <p className="notice notice-error">{unavailable}</p>}
        {p.today.status === 'changed' && (
          <>
            <p>{t.changed}</p>
            <ul className="stack">{[p.today.tss, p.today.isr].map(ruleLine)}</ul>
            {figures(p.today.figures, p.today.difference)}
            {detail.data.permissions.canPost && !p.recomputations.some((r) => p.today.status === 'changed' && r.tss.id === p.today.tss.id && r.isr.id === p.today.isr.id) && <RecomputeButton spaceId={spaceId} payslipId={p.id} m={m} />}
          </>
        )}
      </section>

      {p.recomputations.length > 0 && (
        <section className="card wide-card" aria-labelledby="slip-recomputed">
          <h2 id="slip-recomputed">{t.recomputations}</h2>
          {p.recomputations.map((r) => (
            <div key={r.id} className="stack">
              <p className="hint-text">{format(t.recomputedWith, { tss: r.tss.title, tssV: String(r.tss.version), isr: r.isr.title, isrV: String(r.isr.version), date: day(r.createdAt) })}</p>
              {figures(r.figures, r.difference)}
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
