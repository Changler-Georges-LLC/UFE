export function LogoMark({ size = 32 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 34 34" aria-hidden="true">
      <rect width="34" height="34" rx="10" fill="#0E1A2B" />
      <path d="M9 12v6a8 8 0 0 0 16 0v-6" fill="none" stroke="#9FB4FF" strokeWidth="3" strokeLinecap="round" />
      <circle cx="17" cy="11" r="2.5" fill="#FF9B6A" />
    </svg>
  );
}
