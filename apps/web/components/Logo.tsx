/**
 * The UFE mark: a rounded tile, the U and the dot above it — the original shape, in the "Claridad"
 * colours. On the deep-green surfaces the tile is one shade lighter so it stays visible.
 */
export function LogoMark({ size = 32, onDeep = false }: { size?: number; onDeep?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 34 34" aria-hidden="true" style={{ flex: 'none' }}>
      <rect width="34" height="34" rx="10" fill={onDeep ? '#135A50' : '#0B3D36'} />
      <path d="M9 12v6a8 8 0 0 0 16 0v-6" fill="none" stroke="#A8E6D8" strokeWidth="3" strokeLinecap="round" />
      <circle cx="17" cy="11" r="2.5" fill="#F4A340" />
    </svg>
  );
}
