'use client';

import { CAPABILITY_KINDS } from '@ufe/shared';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect } from 'react';
import { format, type Messages } from '@/lib/i18n';
import { previewOn, type SpacePlan } from '@/lib/plans';

/**
 * US-074 / FR-154, FR-156: during the trial, how long is left; after it, on a page whose new records
 * the plan unlocks, that everything here is still the person's to see — and what adding needs.
 */
export function PlanBanner({ plan, m }: { plan: SpacePlan; m: Messages['plans'] }) {
  const path = usePathname();
  const name = m.names[plan.paidPlan];
  const preview = previewOn(path, plan, CAPABILITY_KINDS) !== null;
  // US-078 / FR-154, FR-157: on Gratis, a page whose new records the plan unlocks is read-only — its
  // data is all there (links and downloads work), but nothing on it can be filled in or submitted.
  useEffect(() => {
    if (!preview) return;
    const main = document.querySelector('main');
    if (!main) return;
    const freeze = () => {
      for (const el of main.querySelectorAll<HTMLElement>('form, button, input, select, textarea')) {
        if (el.closest('.plan-banner') || el.hasAttribute('data-plan-frozen')) continue;
        el.setAttribute('data-plan-frozen', '');
        if (el.tagName === 'FORM') el.setAttribute('inert', '');
        else (el as HTMLButtonElement).disabled = true;
      }
    };
    freeze();
    const watch = new MutationObserver(freeze);
    watch.observe(main, { childList: true, subtree: true });
    return () => watch.disconnect();
  }, [preview, path]);
  if (preview) {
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
