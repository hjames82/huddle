import type { ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { useWorkspace } from '../state/workspace';
import { useCommands } from '../state/commands';
import { Icon, type IconName } from '../components/ui/Icon';
import { Tabs } from '../components/ui/Tabs';

/** Page header + Later tabs, shared by many pages (kept apart so the Discover pages can load on demand). */
export function PageHead({ title, icon, children }: { title: string; icon?: IconName; children?: ReactNode }) {
  return (
    <header className="page-head">
      {icon && (
        <span className="page-head-icon" aria-hidden>
          <Icon name={icon} size={18} />
        </span>
      )}
      <h1>{title}</h1>
      <div className="grow" />
      {children}
    </header>
  );
}

/** Later = Saved items + Reminders, as two tabs under one header. */
export function LaterTabs({ current }: { current: 'saved' | 'reminders' }) {
  const { wid } = useWorkspace();
  const nav = useNavigate();
  const { reminders } = useCommands();
  const due = reminders.filter((r) => r.status === 'fired').length;
  return (
    <div className="page-sub">
      <Tabs<'saved' | 'reminders'>
        label="Later"
        value={current}
        onChange={(v) => nav(`/w/${wid}/${v}`)}
        items={[
          { id: 'saved', label: 'Saved', icon: 'bookmark' },
          { id: 'reminders', label: 'Reminders', icon: 'alarm', count: due },
        ]}
      />
    </div>
  );
}
