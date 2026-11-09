import type { FigureLabel as Label } from '@ufe/shared';
import type { Messages } from '@/lib/i18n';

const CLASS: Record<Label, string> = {
  verified: 'tag tag-green',
  stale: 'tag tag-orange',
  user_recorded: 'tag',
  computed: 'tag tag-blue',
  estimated: 'tag tag-estimated',
};

/**
 * US-108 / FR-239: one of five labels, the same way everywhere — so a figure always says what it is:
 * verified by a provider, stale, recorded by you, computed from your entries, or estimated.
 */
export function FigureLabel({ label, source, m }: { label: Label; source?: string; m: Messages['figureLabels'] }) {
  return (
    <span className={`${CLASS[label]} figure-label`} data-label={label} title={m.help[label]}>
      {source ? `${m.labels[label]} · ${source}` : m.labels[label]}
    </span>
  );
}
