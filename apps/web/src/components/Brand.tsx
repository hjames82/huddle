/** Broken's mark: two overlapping speech bubbles in a rounded square (not anyone else's logo). */
export function BrandMark({ size = 28 }: { size?: number }) {
  return (
    <svg className="brand-mark" width={size} height={size} viewBox="0 0 32 32" aria-hidden focusable="false">
      <rect width="32" height="32" rx="8" fill="var(--accent)" />
      <path d="M8 10.5A3.5 3.5 0 0111.5 7h7A3.5 3.5 0 0122 10.5v4a3.5 3.5 0 01-3.5 3.5H14l-4 3v-3.3A3.5 3.5 0 018 14.5z" fill="#fff" />
      <path d="M24 13.2a3 3 0 011 2.3v3.5a3 3 0 01-2 2.8V25l-3.4-2.5H16a3 3 0 01-2.2-1" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" opacity=".75" />
    </svg>
  );
}

export function Brand() {
  return (
    <div className="brand">
      <BrandMark /> Broken
    </div>
  );
}
