import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Icon, type IconName } from './Icon';

export interface MenuItem {
  label: ReactNode;
  icon?: IconName | ReactNode;
  /** Secondary text on the right (a time, a shortcut). */
  hint?: ReactNode;
  onSelect?: () => void;
  danger?: boolean;
  /** Render as a checkable item (true / false); undefined for a plain item. */
  checked?: boolean;
  disabled?: boolean;
  /** Opens a nested list in place (with a Back item). */
  submenu?: MenuEntry[];
  /** For the accessible name when `label` isn't plain text. */
  ariaLabel?: string;
}
export type MenuEntry = MenuItem | 'sep' | { heading: ReactNode } | { custom: ReactNode };

function isItem(e: MenuEntry): e is MenuItem {
  return typeof e === 'object' && !('heading' in e) && !('custom' in e);
}

/**
 * A floating menu anchored to an element, in a portal so scroll containers never clip it.
 * Arrow keys / Home / End move, Enter selects, Escape closes and returns focus to the anchor.
 */
export function MenuPopup({
  anchor,
  items,
  onClose,
  label,
  align = 'start',
  placement = 'auto',
  width = 260,
  header,
  className = '',
}: {
  anchor: RefObject<HTMLElement | null>;
  items: MenuEntry[];
  onClose: () => void;
  label: string;
  align?: 'start' | 'end';
  placement?: 'auto' | 'up' | 'down' | 'right';
  width?: number;
  header?: ReactNode;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [stack, setStack] = useState<MenuEntry[][]>([items]);
  const [pos, setPos] = useState<{ top?: number; bottom?: number; left: number; maxHeight: number } | null>(null);
  const list = stack[stack.length - 1];
  // Keep the root list fresh when the caller re-renders (e.g. a toggled checkbox).
  useEffect(() => setStack((s) => (s.length === 1 ? [items] : s)), [items]);

  useLayoutEffect(() => {
    const place = () => {
      const r = anchor.current?.getBoundingClientRect();
      if (!r) return;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const w = Math.min(width, vw - 16);
      if (placement === 'right') {
        const left = Math.min(r.right + 6, vw - w - 8);
        const below = vh - r.top;
        setPos(below > 320 ? { top: Math.max(8, r.top), left, maxHeight: vh - r.top - 12 } : { bottom: Math.max(8, vh - r.bottom), left, maxHeight: r.bottom - 12 });
        return;
      }
      const spaceBelow = vh - r.bottom;
      const up = placement === 'up' || (placement === 'auto' && spaceBelow < 300 && r.top > spaceBelow);
      let left = align === 'end' ? r.right - w : r.left;
      left = Math.max(8, Math.min(left, vw - w - 8));
      setPos(up ? { bottom: vh - r.top + 4, left, maxHeight: r.top - 12 } : { top: r.bottom + 4, left, maxHeight: spaceBelow - 12 });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [anchor, width, align, placement]);

  // Focus the first item whenever the visible list changes.
  useEffect(() => {
    const first = ref.current?.querySelector<HTMLElement>('[role^=menuitem]:not([aria-disabled=true])');
    first?.focus({ preventScroll: true });
  }, [stack.length, pos === null]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const down = (e: MouseEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t) || anchor.current?.contains(t)) return;
      onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (stack.length > 1) setStack((s) => s.slice(0, -1));
        else {
          onClose();
          anchor.current?.focus();
        }
      }
    };
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('mousedown', down);
      document.removeEventListener('keydown', key, true);
    };
  }, [anchor, onClose, stack.length]);

  function onKeyDown(e: React.KeyboardEvent) {
    const all = [...(ref.current?.querySelectorAll<HTMLElement>('[role^=menuitem]:not([aria-disabled=true])') ?? [])];
    const i = all.indexOf(document.activeElement as HTMLElement);
    let next = -1;
    if (e.key === 'ArrowDown') next = (i + 1) % all.length;
    else if (e.key === 'ArrowUp') next = (i - 1 + all.length) % all.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = all.length - 1;
    else if (e.key === 'Tab') {
      onClose();
      return;
    } else if (e.key === 'ArrowLeft' && stack.length > 1) {
      e.preventDefault();
      setStack((s) => s.slice(0, -1));
      return;
    } else if (e.key.length === 1 && /\S/.test(e.key)) {
      // Type-ahead: jump to the next item starting with the letter.
      const k = e.key.toLowerCase();
      const order = [...all.slice(i + 1), ...all.slice(0, i + 1)];
      order.find((el) => el.textContent?.trim().toLowerCase().startsWith(k))?.focus();
      return;
    }
    if (next >= 0) {
      e.preventDefault();
      all[next]?.focus();
    }
  }

  return createPortal(
    <div
      ref={ref}
      className={`menu ${className}`}
      role="menu"
      aria-label={label}
      onKeyDown={onKeyDown}
      onClick={(e) => e.stopPropagation()}
      style={{ width: Math.min(width, window.innerWidth - 16), top: pos?.top, bottom: pos?.bottom, left: pos?.left ?? -9999, maxHeight: pos?.maxHeight, visibility: pos ? 'visible' : 'hidden' }}
    >
      {stack.length === 1 && header}
      {stack.length > 1 && (
        <button type="button" role="menuitem" className="menu-item menu-back" onClick={() => setStack((s) => s.slice(0, -1))}>
          <span className="menu-icon">
            <Icon name="chevronLeft" />
          </span>
          <span className="menu-label">Back</span>
        </button>
      )}
      {list.map((it, i) => {
        if (it === 'sep') return <div key={i} className="menu-sep" role="separator" />;
        if (!isItem(it)) {
          if ('heading' in it)
            return (
              <div key={i} className="menu-heading" role="presentation">
                {it.heading}
              </div>
            );
          return <div key={i}>{it.custom}</div>;
        }
        const checkable = it.checked !== undefined;
        return (
          <button
            key={i}
            type="button"
            role={checkable ? 'menuitemcheckbox' : 'menuitem'}
            aria-checked={checkable ? it.checked : undefined}
            aria-disabled={it.disabled || undefined}
            aria-haspopup={it.submenu ? 'menu' : undefined}
            aria-label={it.ariaLabel}
            className={`menu-item ${it.danger ? 'danger' : ''}`}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              if (it.disabled) return;
              if (it.submenu) {
                setStack((s) => [...s, it.submenu!]);
                return;
              }
              onClose();
              it.onSelect?.();
            }}
          >
            {(checkable || it.icon) && (
              <span className="menu-icon">{checkable ? it.checked ? <Icon name="check" /> : null : typeof it.icon === 'string' ? <Icon name={it.icon as IconName} /> : it.icon}</span>
            )}
            <span className="menu-label">{it.label}</span>
            {it.hint && <span className="menu-hint">{it.hint}</span>}
            {it.submenu && <Icon name="chevronRight" className="menu-chev" />}
          </button>
        );
      })}
    </div>,
    document.body,
  );
}

/**
 * A button that opens a menu. `children` is the button content; `label` is its accessible
 * name (and tooltip when the button only shows an icon).
 */
export function Menu({
  label,
  items,
  children,
  className = 'icon-btn',
  align = 'start',
  placement,
  width,
  header,
  disabled,
  tooltip = true,
  onOpenChange,
  menuClassName,
}: {
  label: string;
  items: MenuEntry[] | (() => MenuEntry[]);
  children: ReactNode;
  className?: string;
  align?: 'start' | 'end';
  placement?: 'auto' | 'up' | 'down' | 'right';
  width?: number;
  header?: ReactNode;
  disabled?: boolean;
  tooltip?: boolean;
  onOpenChange?: (open: boolean) => void;
  menuClassName?: string;
}) {
  const [open, setOpenState] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const setOpen = (v: boolean) => {
    setOpenState(v);
    onOpenChange?.(v);
  };
  return (
    <>
      <button
        ref={btn}
        type="button"
        className={`${className} ${open ? 'is-open' : ''}`}
        aria-label={label}
        data-tooltip={tooltip && !open ? label : undefined}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOpen(!open);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        {children}
      </button>
      {open && (
        <MenuPopup
          anchor={btn}
          items={typeof items === 'function' ? items() : items}
          label={label}
          align={align}
          placement={placement}
          width={width}
          header={header}
          className={menuClassName}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
