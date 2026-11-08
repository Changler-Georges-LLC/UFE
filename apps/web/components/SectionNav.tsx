import Link from 'next/link';
import type { Messages } from '@/lib/i18n';
import { navFor, type NavSpace } from '@/lib/nav';

/** US-070 / FR-140: every part of UFE that applies to this space, grouped — on Inicio and on the menu. */
export function SectionNav({ space, m, headingLevel = 3 }: { space: NavSpace; m: Messages['nav']; headingLevel?: 2 | 3 }) {
  const Heading = headingLevel === 2 ? 'h2' : 'h3';
  return (
    <nav className="section-nav" aria-label={m.label}>
      {navFor(space).map((g) => (
        <section key={g.group} className="section-nav-group" aria-labelledby={`nav-${g.group}`}>
          <Heading id={`nav-${g.group}`} className="section-nav-title">
            {m.groups[g.group as keyof Messages['nav']['groups']]}
          </Heading>
          <div className="quick-links">
            {g.items.map((i) => (
              <Link key={i.key} href={i.href} className="btn btn-ghost">
                {m.items[i.key as keyof Messages['nav']['items']]}
              </Link>
            ))}
          </div>
        </section>
      ))}
    </nav>
  );
}
