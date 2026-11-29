import type { ReactNode } from 'react';

/** Count pill: red for mentions/attention, `soft` for informational counts. */
export function Badge({ count, tone = 'danger', label, max = 99 }: { count: number; tone?: 'danger' | 'soft' | 'neutral'; label?: string; max?: number }) {
  if (!count) return null;
  return (
    <span className={`badge ${tone === 'danger' ? '' : tone}`} aria-label={label}>
      {count > max ? `${max}+` : count}
    </span>
  );
}

/** Small outlined label next to a name ("Guest", "Bot", "archived"). */
export function Tag({ children, tone }: { children: ReactNode; tone?: 'accent' | 'warn' | 'danger' }) {
  return <span className={`tag ${tone ?? ''}`}>{children}</span>;
}
