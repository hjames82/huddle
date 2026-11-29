import { useRef, type ReactNode } from 'react';
import { Icon, type IconName } from './Icon';

export interface TabItem<T extends string> {
  id: T;
  label: ReactNode;
  icon?: IconName;
  count?: number | null;
  hidden?: boolean;
}

/**
 * Underlined tabs (channel header, dialogs, pages). Arrow keys move between tabs, as the
 * WAI-ARIA tabs pattern expects; the selected tab is the only one in the tab order.
 */
export function Tabs<T extends string>({ items, value, onChange, label, className = '', size = 'md' }: { items: TabItem<T>[]; value: T; onChange: (v: T) => void; label: string; className?: string; size?: 'sm' | 'md' }) {
  const ref = useRef<HTMLDivElement>(null);
  const shown = items.filter((t) => !t.hidden);
  return (
    <div
      ref={ref}
      className={`tabs ${size} ${className}`}
      role="tablist"
      aria-label={label}
      onKeyDown={(e) => {
        const i = shown.findIndex((t) => t.id === value);
        let n = -1;
        if (e.key === 'ArrowRight') n = (i + 1) % shown.length;
        else if (e.key === 'ArrowLeft') n = (i - 1 + shown.length) % shown.length;
        else if (e.key === 'Home') n = 0;
        else if (e.key === 'End') n = shown.length - 1;
        if (n < 0) return;
        e.preventDefault();
        onChange(shown[n].id);
        window.requestAnimationFrame(() => ref.current?.querySelector<HTMLElement>('[aria-selected=true]')?.focus());
      }}
    >
      {shown.map((t) => (
        <button key={t.id} type="button" role="tab" aria-selected={t.id === value} tabIndex={t.id === value ? 0 : -1} className={`tab ${t.id === value ? 'on' : ''}`} onClick={() => onChange(t.id)}>
          {t.icon && <Icon name={t.icon} size={14} />}
          <span>{t.label}</span>
          {t.count ? <span className="tab-count">{t.count}</span> : null}
        </button>
      ))}
    </div>
  );
}

/** Small segmented control (Light / Dark / System, filters). */
export function Segmented<T extends string>({ items, value, onChange, label }: { items: { id: T; label: ReactNode; icon?: IconName }[]; value: T; onChange: (v: T) => void; label: string }) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {items.map((t) => (
        <button key={t.id} type="button" role="radio" aria-checked={t.id === value} className={t.id === value ? 'on' : ''} onClick={() => onChange(t.id)}>
          {t.icon && <Icon name={t.icon} size={14} />}
          {t.label}
        </button>
      ))}
    </div>
  );
}
