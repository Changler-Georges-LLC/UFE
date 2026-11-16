export type SpaceKind = 'personal' | 'household' | 'business';

export function SpaceIcon({ kind }: { kind: SpaceKind }) {
  const paths = {
    personal: (
      <>
        <circle cx="12" cy="8" r="4" />
        <path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6" />
      </>
    ),
    household: (
      <>
        <path d="M3 11l9-7 9 7" />
        <path d="M5 10v10h14V10" />
      </>
    ),
    business: (
      <>
        <path d="M4 9h16l-1-5H5z" />
        <path d="M5 9v11h14V9" />
        <path d="M10 20v-5h4v5" />
      </>
    ),
  };
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[kind]}
    </svg>
  );
}
