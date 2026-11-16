import type { ReactNode } from 'react';
import { TREATMENT_CLASS, type TreatmentKind } from '@/lib/treatments';

/** US-082 / FR-168: the label that says what kind of statement this is — exactly one kind. */
export function Treatment({ kind, label, title }: { kind: TreatmentKind; label: string; title?: string }) {
  return (
    <span className={TREATMENT_CLASS[kind]} data-treatment={kind} title={title}>
      {label}
    </span>
  );
}

/**
 * US-082 / FR-169, AC-15.3: an estimate is one unit — its label, its figure(s) and its basis, together,
 * so the figure is never seen without what it rests on. It is never styled as something payable.
 * The basis is required: an estimate without one does not render.
 */
export function Estimate({ label, basis, children }: { label: string; basis: string; children: ReactNode }) {
  if (!basis.trim()) return null;
  return (
    <span className="estimate" data-treatment="estimate" data-label="estimated" role="group" aria-label={label}>
      <span className={TREATMENT_CLASS.estimate}>{label}</span>
      <span className="estimate-figure">≈ {children}</span>
      <span className="estimate-basis">{basis}</span>
    </span>
  );
}
