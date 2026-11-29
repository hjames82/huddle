import type { ReactNode } from 'react';
import { Menu, type MenuEntry } from './ui/Menu';

export interface PopItem {
  label: string;
  hint?: string;
  onSelect: () => void;
  danger?: boolean;
}

/** A button with a dropdown of simple actions; a thin wrapper over the shared Menu. */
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
  const entries: MenuEntry[] = items.map((it) => ({ label: it.label, hint: it.hint, danger: it.danger, onSelect: it.onSelect }));
  return (
    <Menu
      label={title}
      className={className}
      items={entries}
      header={heading ? <div className="menu-heading">{heading}</div> : undefined}
      align={align === 'right' ? 'end' : 'start'}
      placement={up ? 'up' : 'auto'}
      disabled={disabled}
      tooltip={typeof label !== 'string'}
    >
      {label}
    </Menu>
  );
}
