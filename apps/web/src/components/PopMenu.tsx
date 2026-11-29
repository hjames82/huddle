import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';

export interface PopItem {
  label: string;
  hint?: string;
  onSelect: () => void;
  danger?: boolean;
}

/** A small accessible dropdown: button + menu that closes on outside click, Escape or selection. */
export function PopMenu({
  label,
  title,
  items,
  heading,
  className = 'icon-btn sm',
  align = 'right',
  up = false,
  disabled,
}: {
  label: ReactNode;
  title: string;
  items: PopItem[];
  heading?: string;
  className?: string;
  align?: 'left' | 'right';
  up?: boolean;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  // Fixed positioning so the menu is never clipped by a scrolling sidebar or message list.
  const [pos, setPos] = useState<CSSProperties>({});
  const wrap = useRef<HTMLSpanElement>(null);
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    first.current?.focus();
    const down = (e: MouseEvent) => !wrap.current?.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => e.key === 'Escape' && (e.stopPropagation(), setOpen(false));
    const close = () => setOpen(false);
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('mousedown', down);
      document.removeEventListener('keydown', key, true);
      window.removeEventListener('resize', close);
    };
  }, [open]);
  return (
    <span className="pop-wrap" ref={wrap}>
      <button type="button" className={className} title={title} aria-label={title} aria-haspopup="menu" aria-expanded={open} disabled={disabled} onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          const vw = window.innerWidth;
          const vh = window.innerHeight;
          const openUp = up || r.bottom > vh * 0.6;
          setPos({
            position: 'fixed',
            ...(openUp ? { bottom: vh - r.top + 6 } : { top: r.bottom + 4 }),
            ...(align === 'right' ? { right: Math.max(8, vw - r.right) } : { left: Math.max(8, Math.min(r.left, vw - 248)) }),
            maxHeight: openUp ? r.top - 16 : vh - r.bottom - 16,
            overflowY: 'auto',
          });
          setOpen((o) => !o);
        }}>
        {label}
      </button>
      {open && (
        <div className="pop-menu" style={pos} role="menu" aria-label={title}>
          {heading && <div className="pop-heading">{heading}</div>}
          {items.map((it, i) => (
            <button
              key={it.label}
              ref={i === 0 ? first : undefined}
              type="button"
              role="menuitem"
              className={`pop-item ${it.danger ? 'danger' : ''}`}
              onKeyDown={(e) => {
                const btns = [...(e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('.pop-item') ?? [])];
                const idx = btns.indexOf(e.currentTarget);
                if (e.key === 'ArrowDown') (e.preventDefault(), btns[(idx + 1) % btns.length]?.focus());
                if (e.key === 'ArrowUp') (e.preventDefault(), btns[(idx - 1 + btns.length) % btns.length]?.focus());
              }}
              onClick={() => {
                setOpen(false);
                it.onSelect();
              }}
            >
              <span>{it.label}</span>
              {it.hint && <span className="muted small">{it.hint}</span>}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}
