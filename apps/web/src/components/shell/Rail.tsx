import type { ReactNode } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { canCreateOrRequestChannel, canInviteOrRequest, canStartDirectMessage, isAdmin, type WorkspaceSummary } from '@huddle/shared';
import { useWorkspace } from '../../state/workspace';
import { useAuth } from '../../state/auth';
import { useCommands } from '../../state/commands';
import { useThreads } from '../../state/threads';
import { useNotify } from '../../state/notify';
import { useShell } from '../../state/shell';
import { usePeople } from '../../state/people';
import { useAvailability } from '../Availability';
import { Avatar } from '../Avatar';
import { Icon, type IconName } from '../ui/Icon';
import { Menu, type MenuEntry } from '../ui/Menu';

const wsInitials = (name: string) => name.replace(/\s+/g, '').slice(0, 2).toUpperCase();

function RailLink({ to, icon, label, active, badge }: { to: string; icon: IconName; label: string; active: boolean; badge?: number }) {
  return (
    <Link to={to} className={`rail-item ${active ? 'active' : ''}`} aria-current={active ? 'page' : undefined}>
      <span className="rail-icon">
        <Icon name={icon} size={18} />
      </span>
      <span className="rail-label">{label}</span>
      {!!badge && (
        <span className="rail-badge" aria-label={`${badge} unread`}>
          {badge > 99 ? '99+' : badge}
        </span>
      )}
    </Link>
  );
}

/** The narrow column on the far left: workspaces, Home / DMs / Activity / Later / More, new, you. */
export function Rail({ workspaces }: { workspaces: WorkspaceSummary[] }) {
  const { wid, workspace, me, channels, online } = useWorkspace();
  const { user, signOut } = useAuth();
  const { reminders } = useCommands();
  const { unreadThreads } = useThreads();
  const { openPreferences } = useNotify();
  const { openDialog } = useShell();
  const { openProfile } = usePeople();
  const avail = useAvailability();
  const nav = useNavigate();
  const loc = useLocation();
  const s = workspace.settings;
  const base = `/w/${wid}`;
  const page = loc.pathname.slice(base.length).split('/')[1] ?? '';

  const dmUnread = channels.filter((c) => (c.kind === 'dm' || c.kind === 'group_dm') && !c.muted && (c.unreadCount ?? 0) > 0).length;
  const mentions = channels.reduce((n, c) => n + (c.kind === 'public' || c.kind === 'private' ? (c.muted ? 0 : c.mentionCount ?? 0) : 0), 0);
  const due = reminders.filter((r) => r.status === 'fired').length;
  const morePages = ['files', 'canvases', 'canvas', 'list', 'drafts', 'people', 'browse', 'search', 'admin', 'apps', 'workflows'];

  const more: MenuEntry[] = [
    { label: 'Files', icon: 'file', onSelect: () => nav(`${base}/files`) },
    { label: 'Canvases & lists', icon: 'layers', onSelect: () => nav(`${base}/canvases`) }, // collab
    { label: 'Drafts & sent', icon: 'send', onSelect: () => nav(`${base}/drafts`) },
    { label: 'Reminders', icon: 'alarm', hint: due ? `${due} due` : undefined, onSelect: () => nav(`${base}/reminders`) },
    { label: 'People & groups', icon: 'users', onSelect: () => nav(`${base}/people`) },
    ...(me.role !== 'guest' ? [{ label: 'Browse channels', icon: 'hash' as const, onSelect: () => nav(`${base}/browse`) }] : []),
    { label: 'Search', icon: 'search', onSelect: () => nav(`${base}/search`) },
    { label: 'Apps', icon: 'apps', onSelect: () => nav(`${base}/apps`) }, // apps
    { label: 'Workflows', icon: 'flow', onSelect: () => nav(`${base}/workflows`) }, // workflows
    ...(isAdmin(me.role) ? (['sep', { label: 'Admin', icon: 'settings' as const, onSelect: () => nav(`${base}/admin`) }] as MenuEntry[]) : []),
  ];

  const create: MenuEntry[] = [
    ...(canStartDirectMessage(me.role, s) ? [{ label: 'Message', icon: 'message' as const, onSelect: () => openDialog('dm') }] : []),
    ...(canCreateOrRequestChannel(me.role, s) ? [{ label: 'Channel', icon: 'hash' as const, onSelect: () => openDialog('channel') }] : []),
    ...(canInviteOrRequest(me.role, s) ? [{ label: 'Invite people', icon: 'userPlus' as const, onSelect: () => openDialog('invite') }] : []),
  ];

  const header: ReactNode = (
    <div className="menu-header">
      <Avatar name={me.displayName} url={user?.avatarUrl} id={me.userId} size={36} online={online.has(me.userId)} />
      <div className="grow">
        <b>{me.displayName}</b>
        <span className="hint">{avail.status}</span>
      </div>
    </div>
  );
  const status = me.statusEmoji || me.statusText;
  const you: MenuEntry[] = [
    { label: status ? `${me.statusEmoji} ${me.statusText}`.trim() : 'Update your status', icon: 'smile', onSelect: () => openDialog('profile') },
    ...avail.items,
    'sep',
    { label: 'Profile', icon: 'user', onSelect: () => openProfile(me.userId) },
    { label: 'Edit profile', icon: 'edit', onSelect: () => openDialog('profile') },
    { label: 'Preferences', icon: 'settings', onSelect: () => openPreferences('appearance') },
    ...(user?.isPlatformAdmin ? [{ label: 'Platform admin', icon: 'shield' as const, onSelect: () => nav('/platform') }] : []), // platform
    'sep',
    { label: `Sign out of ${workspace.name}`, icon: 'logout', onSelect: () => (signOut(), nav('/')) },
  ];

  return (
    <nav className="rail" aria-label="Workspace navigation">
      <div className="rail-workspaces">
        {workspaces.map((w) => (
          <NavLink
            key={w.id}
            to={`/w/${w.id}`}
            className={`rail-ws ${w.id === wid ? 'active' : ''}`}
            aria-label={`${w.name} workspace`}
            aria-current={w.id === wid ? 'true' : undefined}
            data-tooltip={w.name}
          >
            {w.iconUrl ? <img src={w.iconUrl} alt="" /> : wsInitials(w.name)}
          </NavLink>
        ))}
        <Link to="/workspaces" className="rail-ws add" aria-label="Add a workspace" data-tooltip="Add a workspace">
          <Icon name="plus" size={18} />
        </Link>
      </div>
      <RailLink to={base} icon="home" label="Home" active={page === '' || page === 'today' || page === 'c' || page === 'threads'} />
      <RailLink to={`${base}/dms`} icon="message" label="DMs" active={page === 'dms'} badge={dmUnread} />
      <RailLink to={`${base}/activity`} icon="bell" label="Activity" active={page === 'activity'} badge={mentions + unreadThreads} />
      <RailLink to={`${base}/saved`} icon="bookmark" label="Later" active={page === 'saved' || page === 'reminders'} badge={due} />
      <Menu label="More" className={`rail-item rail-more ${morePages.includes(page) ? 'active' : ''}`} items={more} placement="right" width={240} tooltip={false}>
        <span className="rail-icon">
          <Icon name="moreH" size={18} />
        </span>
        <span className="rail-label">More</span>
      </Menu>
      <div className="rail-spacer" />
      {create.length > 0 && (
        <Menu label="New" className="rail-new" items={create} placement="right" width={220} header={<div className="menu-heading">Create</div>}>
          <Icon name="plus" size={18} strokeWidth={2.2} />
        </Menu>
      )}
      <Menu label="Your account" className="rail-you" items={you} placement="right" width={300} header={header} tooltip={false} menuClassName="you-menu">
        <Avatar name={me.displayName} url={user?.avatarUrl} id={me.userId} size={36} online={online.has(me.userId)} />
      </Menu>
      {avail.dialogs}
    </nav>
  );
}
