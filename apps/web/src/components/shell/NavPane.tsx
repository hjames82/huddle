import { useEffect, useState, type ReactNode } from 'react';
import { clientMenuItems } from '../clients/ClientMenu';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { canCreateOrRequestChannel, canInviteOrRequest, canStartDirectMessage, isAdmin, type Channel, type WorkspaceSummary } from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { useWorkspace } from '../../state/workspace';
import { useAuth } from '../../state/auth';
import { useThreads } from '../../state/threads';
import { useAssignedCount } from '../../pages/Actions';
import { useMarkAllRead } from '../../lib/useMarkAllRead';
import { draftKey, useCommands } from '../../state/commands';
import { useNotify } from '../../state/notify';
import { useShell } from '../../state/shell';
import { usePeople } from '../../state/people';
import { useInbox } from '../../state/inbox';
import { SidebarSections, useSidebarActions } from '../SidebarSections';
import { useAvailability } from '../Availability';
import { Avatar } from '../Avatar';
import { ChannelGlyph } from './ChannelGlyph';
import { WorkspaceTile } from './WorkspaceTile';
import { Icon, type IconName } from '../ui/Icon';
import { Menu, type MenuEntry } from '../ui/Menu';
import { useToast } from '../ui/Toast';
import { HuddleSideBadge } from '../huddles/HuddleBits';
import { HuddleBar } from '../huddles/HuddleCall';
import { AskAiButton } from '../mcp/AskAi';

export const MOD_KEY = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';

function NavItem({ to, icon, label, count, hot, match }: { to: string; icon: IconName; label: string; count?: number; hot?: boolean; match?: (path: string) => boolean }) {
  const loc = useLocation();
  const forced = match?.(loc.pathname);
  return (
    <NavLink
      to={to}
      className={({ isActive }) => `side-item nav-item ${isActive || forced ? 'active' : ''} ${hot && count ? 'unread' : ''}`}
      aria-label={count ? `${label}, ${count}` : label}
    >
      <span className="side-icon">
        <Icon name={icon} size={17} />
      </span>
      <span className="side-label">{label}</span>
      {!!count && <span className={hot ? 'side-badge' : 'side-count'}>{count > 99 ? '99+' : count}</span>}
    </NavLink>
  );
}

/**
 * v2 navigation pane: workspace switcher, "Jump to anything", the triage views (Today, Actions,
 * Threads…), then Spaces (channels, with your custom sections and stars) and People (DMs).
 * Light by default (the look decides), never an icon rail.
 */
export function NavPane() {
  const { wid, workspace, me, channels, channelLabel, online, members } = useWorkspace();
  const { user, signOut } = useAuth();
  const nav = useNavigate();
  const loc = useLocation();
  const toast = useToast();
  const { drafts, scheduled } = useCommands();
  const { openPreferences } = useNotify();
  const { openDialog, openPalette, setDrawerOpen } = useShell();
  const { openProfile } = usePeople();
  const { unreadThreads } = useThreads();
  const assigned = useAssignedCount();
  const { count: todayCount } = useInbox();
  const markAllRead = useMarkAllRead();
  const actions = useSidebarActions();
  const avail = useAvailability();
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const s = workspace.settings;
  const base = `/w/${wid}`;
  const draftCount = drafts.size + scheduled.length;
  const unreadConvos = channels.filter((c) => !c.muted && (c.unreadCount ?? 0) > 0).length;
  const anyUnread = channels.some((c) => (c.unreadCount ?? 0) > 0 || (c.mentionCount ?? 0) > 0);
  const hasDms = channels.some((c) => c.kind === 'dm' || c.kind === 'group_dm');
  const canNewChannel = canCreateOrRequestChannel(me.role, s);
  const canDm = canStartDirectMessage(me.role, s);
  const inviter = canInviteOrRequest(me.role, s);

  useEffect(() => {
    api.listWorkspaces().then((r) => setWorkspaces(r.workspaces)).catch(() => {});
  }, [wid]);

  // Apps: the built-in bot's DM lives under Apps rather than People.
  const bot = members.find((m) => m.isBot && m.email === 'huddlebot@bots.huddle.invalid');
  const botDm = bot ? channels.find((c) => c.kind === 'dm' && (c.memberIds ?? []).includes(bot.userId)) : undefined;
  async function openBot() {
    if (botDm) return nav(`${base}/c/${botDm.id}`);
    if (!bot) return nav(`${base}/reminders`);
    try {
      const r = await api.openDm(wid, [bot.userId]);
      nav(`${base}/c/${r.channel.id}`);
    } catch (e) {
      toast(errMsg(e), 'error');
    }
  }

  const item = (c: Channel) => {
    const muted = !!c.muted;
    const unread = (c.unreadCount ?? 0) > 0 && !muted;
    const mentions = c.mentionCount ?? 0;
    const isDm = c.kind === 'dm' || c.kind === 'group_dm';
    const other = c.kind === 'dm' ? (c.memberIds ?? []).find((id) => id !== user?.id) : undefined;
    const isSelf = c.kind === 'dm' && !other;
    const label = channelLabel(c);
    const presence = c.kind === 'dm' && other ? (online.has(other) ? ', active' : ', away') : '';
    return (
      <NavLink
        to={`${base}/c/${c.id}`}
        className={({ isActive }) => `side-item ${isActive ? 'active' : ''} ${unread ? 'unread' : ''} ${muted ? 'muted-ch' : ''} ${isDm ? 'dm' : ''}`}
        aria-label={`${isDm ? '' : c.kind === 'private' ? 'Private space ' : 'Space '}${label}${isSelf ? ' (you)' : ''}${presence}${mentions && !muted ? `, ${mentions} mentions` : unread ? ', unread' : ''}`}
      >
        <span className="side-icon">
          <ChannelGlyph channel={c} size={20} presence tile />
        </span>
        <span className="side-label">
          {label}
          {isSelf && <span className="side-you"> you</span>}
        </span>
        {drafts.has(draftKey(c.id)) && !(mentions > 0 && !muted) && (
          <span className="side-draft" title="Unsent draft">
            <Icon name="edit" size={13} />
          </span>
        )}
        <HuddleSideBadge channelId={c.id} />
        {mentions > 0 && !muted ? <span className="side-badge">{mentions}</span> : unread ? <span className="side-dot" aria-hidden /> : null}
      </NavLink>
    );
  };

  const role = me.role === 'owner' ? 'Workspace owner' : me.role === 'admin' ? 'Workspace admin' : me.role === 'guest' ? 'Guest' : 'Member';
  const status = me.statusEmoji || me.statusText;
  const optionsMenu: MenuEntry[] = [
    ...actions.prefItems,
    'sep',
    {
      label: 'Mark all as read',
      icon: 'check',
      hint: 'Shift Esc',
      disabled: !anyUnread,
      onSelect: () =>
        markAllRead()
          .then(() => toast('All conversations marked as read', 'success'))
          .catch((e) => toast(errMsg(e), 'error')),
    },
  ];
  const others = workspaces.filter((w) => w.id !== wid);
  const wsMenu: MenuEntry[] = [
    { label: status ? `${me.statusEmoji} ${me.statusText}`.trim() : 'Set a status', icon: 'smile', onSelect: () => openDialog('profile') },
    ...avail.items,
    { label: 'Your profile', icon: 'user', onSelect: () => openProfile(me.userId) },
    'sep',
    ...(others.length
      ? ([{ heading: 'Switch workspace' }, ...others.map((w) => ({ label: w.name, icon: <WorkspaceTile name={w.name} iconUrl={w.iconUrl} size={20} />, onSelect: () => nav(`/w/${w.id}`) }))] as MenuEntry[])
      : []),
    { label: 'Join or create a workspace', icon: 'layers', onSelect: () => nav('/workspaces') },
    'sep',
    ...(inviter ? [{ label: `Invite people to ${workspace.name}`, icon: 'userPlus' as const, onSelect: () => openDialog('invite') }] : []),
    ...clientMenuItems(me.role, workspace.settings, openDialog), // clients
    { label: 'Preferences', icon: 'settings', hint: `${MOD_KEY} ,`, onSelect: () => openPreferences('appearance') },
    { label: 'Notifications', icon: 'bell', onSelect: () => openPreferences('notifications') },
    { label: 'Sidebar', icon: 'sliders', submenu: optionsMenu },
    ...(isAdmin(me.role) ? [{ label: 'Admin console', icon: 'shield' as const, onSelect: () => nav(`${base}/admin`) }] : []),
    ...(user?.isPlatformAdmin ? [{ label: 'Platform console', icon: 'globe' as const, onSelect: () => nav('/platform') }] : []),
    'sep',
    { label: `Sign out of ${workspace.name}`, icon: 'logout', onSelect: () => (signOut(), nav('/')) },
  ];
  const create: MenuEntry[] = [
    ...(canDm ? [{ label: 'New message', icon: 'compose' as const, onSelect: () => openDialog('dm') }] : []),
    ...(canNewChannel ? [{ label: 'New space', icon: 'hash' as const, onSelect: () => openDialog('channel') }] : []),
    ...(me.role !== 'guest' ? [{ label: 'Browse spaces', icon: 'search' as const, onSelect: () => nav(`${base}/browse`) }] : []),
    ...(inviter ? (['sep', { label: 'Invite people', icon: 'userPlus' as const, onSelect: () => openDialog('invite') }] as MenuEntry[]) : []),
  ];
  const botActive = !!botDm && loc.pathname.includes(`/c/${botDm.id}`);
  const header: ReactNode = (
    <div className="menu-header">
      <Avatar name={me.displayName} url={user?.avatarUrl} id={me.userId} size={36} online={online.has(me.userId)} />
      <div className="grow">
        <b>{me.displayName}</b>
        <span className="hint">
          {role} · {avail.status}
        </span>
      </div>
    </div>
  );

  return (
    // Phones: picking anything closes the navigation sheet (even the page you're already on).
    <nav className="navpane sidebar" aria-label="Main" onClick={(e) => (e.target as HTMLElement).closest('a') && setDrawerOpen(false)}>
      <div className="nav-top">
        <button type="button" className="icon-btn phone-back nav-close" aria-label="Close navigation" onClick={() => setDrawerOpen(false)}>
          <Icon name="close" size={20} />
        </button>
        <Menu label={`${workspace.name} and account menu`} className="ws-switch" items={wsMenu} width={300} tooltip={false} header={header} menuClassName="you-menu">
          <WorkspaceTile name={workspace.name} iconUrl={workspace.iconUrl} size={32} />
          <span className="ws-switch-text">
            <b>{workspace.name}</b>
            <span>
              {me.statusEmoji && <span aria-hidden>{me.statusEmoji} </span>}
              {me.displayName}
            </span>
          </span>
          <Icon name="chevronUp" size={10} strokeWidth={2.4} className="ws-switch-chev up" />
          <Icon name="chevronDown" size={10} strokeWidth={2.4} className="ws-switch-chev down" />
        </Menu>
        <button type="button" className="nav-jump" onClick={() => openPalette('jump')} aria-keyshortcuts="Control+K Meta+K">
          <Icon name="search" size={15} />
          <span className="grow">Jump to anything</span>
          <kbd>{MOD_KEY}K</kbd>
        </button>
      </div>
      <div className="side-scroll">
        <ul className="side-list side-top">
          <li>
            <NavItem to={`${base}/today`} icon="sun" label="Today" count={todayCount} hot />
          </li>
          <li>
            <NavItem to={`${base}/actions`} icon="checkCircle" label="Actions" count={assigned} />
          </li>
          {s.features.threads && (
            <li>
              <NavItem to={`${base}/threads`} icon="threads" label="Threads" count={unreadThreads} hot />
            </li>
          )}
          <li>
            <NavItem to={`${base}/drafts`} icon="edit" label="Drafts" count={draftCount} />
          </li>
          <li>
            <NavItem to={`${base}/unreads`} icon="unread" label="All unreads" count={unreadConvos} />
          </li>
          <li>
            <NavItem to={`${base}/saved`} icon="bookmark" label="Later" match={(p) => p.startsWith(`${base}/reminders`)} />
          </li>
          <li>
            <NavItem to={`${base}/files`} icon="file" label="Files" />
          </li>
          <li>
            <NavItem to={`${base}/canvases`} icon="layers" label="Canvases & lists" match={(p) => p.startsWith(`${base}/canvas/`) || p.startsWith(`${base}/list/`)} />
          </li>
          <li>
            <NavItem to={`${base}/workflows`} icon="flow" label="Workflows" />
          </li>
        </ul>

        <SidebarSections
          actions={actions}
          renderItem={item}
          titleFor={(key, title) => (key === 'channels' ? 'Spaces' : key === 'dms' ? 'People' : title)}
          hide={(c, key) => key === 'dms' && !!botDm && c.id === botDm.id}
          onNewChannel={canNewChannel ? () => openDialog('channel') : undefined}
          onNewDm={canDm ? () => openDialog('dm') : undefined}
          channelsFooter={
            me.role !== 'guest' && (
              <li>
                <button type="button" className="side-item subtle" onClick={() => nav(`${base}/browse`)}>
                  <span className="side-icon">
                    <span className="side-add">
                      <Icon name="search" size={12} strokeWidth={2.4} />
                    </span>
                  </span>
                  <span className="side-label">Browse spaces</span>
                </button>
              </li>
            )
          }
          dmsFooter={
            (inviter || (canDm && !hasDms)) && (
              <li>
                <button type="button" className="side-item subtle" onClick={() => openDialog(inviter ? 'invite' : 'dm')}>
                  <span className="side-icon">
                    <span className="side-add">
                      <Icon name="plus" size={12} strokeWidth={2.4} />
                    </span>
                  </span>
                  <span className="side-label">{inviter ? 'Invite people' : 'Message someone'}</span>
                </button>
              </li>
            )
          }
        />

        <div className="side-group">
          <div className="side-section">
            <span className="section-toggle static">
              <span className="section-name">Apps</span>
            </span>
          </div>
          <ul className="side-list">
            <li>
              <button
                type="button"
                className={`side-item ${botDm && (botDm.unreadCount ?? 0) > 0 ? 'unread' : ''} ${botActive ? 'active' : ''}`}
                aria-current={botActive ? 'page' : undefined}
                onClick={openBot}
              >
                <span className="side-icon">
                  <span className="app-tile" aria-hidden>
                    <Icon name="bot" size={13} strokeWidth={2.2} />
                  </span>
                </span>
                <span className="side-label">Brokenbot</span>
                {!!botDm?.mentionCount && <span className="side-badge">{botDm.mentionCount}</span>}
              </button>
            </li>
          </ul>
        </div>
      </div>
      <HuddleBar />
      <div className="nav-foot">
        <AskAiButton />
        {create.length > 0 && (
          <Menu label="New conversation" className="side-item nav-new" items={create} placement="up" width={240} tooltip={false}>
            <span className="side-icon">
              <Icon name="plus" size={17} />
            </span>
            <span className="side-label">New conversation</span>
          </Menu>
        )}
      </div>
      {actions.dialogs}
      {avail.dialogs}
    </nav>
  );
}
