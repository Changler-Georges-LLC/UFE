'use client';

import { CAPABILITY_KINDS } from '@ufe/shared';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { format, type Messages } from '@/lib/i18n';
import { previewOn, type SpacePlan } from '@/lib/plans';

/**
 * US-074 / FR-154, FR-156: during the trial, how long is left; after it, on a page whose new records
 * the plan unlocks, that everything here is still the person's to see — and what adding needs.
 */
export function PlanBanner({ plan, m }: { plan: SpacePlan; m: Messages['plans'] }) {
  const path = usePathname();
  const name = m.names[plan.paidPlan];
  if (previewOn(path, plan, CAPABILITY_KINDS)) {
    return (
      <div className="notice notice-info plan-banner" role="status">
        {format(m.preview, { plan: name })} <Link href="/ajustes#plan">{m.see}</Link>
      </div>
    );
  }
  if (plan.status === 'trial' && path === '/inicio') {
    return (
      <div className="notice plan-banner" role="status">
        {format(plan.trialDaysLeft === 1 ? m.trialLastDay : m.trial, { plan: name, days: String(plan.trialDaysLeft) })} <Link href="/ajustes#plan">{m.see}</Link>
      </div>
    );
  }
  return null;
}
