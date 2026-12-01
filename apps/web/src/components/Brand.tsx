/**
 * Broken's mark: a speech bubble with a clean diagonal break, white on the look's accent tile.
 * Geometry comes from scripts/brand/mark.py (see docs/brand/README.md); keep the two in sync.
 */
export const MARK_PATH =
  'M36.95 8H21A14 14 0 0 0 7 22V52Q7 57 11 54L19 47.6Q22 46 25 46H26.06ZM42.66 5.5H43.72A14 14 0 0 1 57.72 19.5V29.5A14 14 0 0 1 43.72 43.5H31.77Z';

export function BrandMark({ size = 28 }: { size?: number }) {
  return (
    <svg className="brand-mark" width={size} height={size} viewBox="0 0 64 64" aria-hidden focusable="false">
      <rect width="64" height="64" rx="14.4" fill="var(--accent)" />
      <path transform="translate(8.7 10.82) scale(0.72)" d={MARK_PATH} fill="#fff" />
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

/** Full-screen loading state: the mark over a quiet label. */
export function Splash({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="splash" role="status" aria-live="polite">
      <BrandMark size={48} />
      <span>{label}</span>
    </div>
  );
}
