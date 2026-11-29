import type { ReactNode } from 'react';
import { Icon, type IconName } from './ui/Icon';

/** Empty state: a soft icon tile, a title, one helpful line, and an optional action. */
export function Empty({ icon, title, children, action }: { icon: IconName; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-icon" aria-hidden>
        <Icon name={icon} size={28} strokeWidth={1.75} />
      </div>
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}
