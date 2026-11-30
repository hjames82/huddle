import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { canCreateOrRequestChannel, canInviteOrRequest, canStartDirectMessage, isAdmin, type Channel } from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { useWorkspace } from '../state/workspace';
import { useAuth } from '../state/auth';
import { useThreads } from '../state/threads';
import { useAssignedCount } from '../pages/Actions';
import { useMarkAllRead } from '../lib/useMarkAllRead';
import { draftKey, useCommands } from '../state/commands';
import { useNotify } from '../state/notify';
import { useShell } from '../state/shell';
import { SidebarSections, useSidebarActions } from './SidebarSections';
import { ChannelGlyph } from './shell/ChannelGlyph';
import { Icon, type IconName } from './ui/Icon';
import { Menu, type MenuEntry } from './ui/Menu';
import { useToast } from './ui/Toast';
import { useInbox } from '../state/inbox';
import { HuddleSideBadge } from './huddles/HuddleBits';
import { HuddleBar } from './huddles/HuddleCall';
import { clientMenuItems } from './clients/ClientMenu';

function NavItem({ to, icon, label, count, bold }: { to: string; icon: IconName; label: string; count?: number; bold?: boolean }) {
  return (
    <NavLink to={to} className={({ isActive }) => `side-item ${isActive ? 'active' : ''} ${bold ? 'unread' : ''}`}>
      <span className="side-icon">
        <Icon name={icon} size={16} />
      </span>
      <span className="side-label">{label}</span>
      {!!count && <span className="side-count">{count}</span>}
    </NavLink>
  );
}

/** Themed sidebar: workspace menu, Threads / Drafts / Files, sections of channels and DMs, apps. */
export function Sidebar() {
  const { wid, workspace, me, channels, channelLabel, online, members } = useWorkspace();
  const { user, signOut } = useAuth();
  const nav = useNavigate();
  const loc = useLocation();
  const toast = useToast();
  const { drafts, scheduled } = useCommands();
  const { openPreferences } = useNotify();
  const { openDialog } = useShell();
  const { unreadThreads } = useThreads();
  const assigned = useAssignedCount();
  const { count: todayCount } = useInbox();
  const markAllRead = useMarkAllRead();
  const actions = useSidebarActions();
  const s = workspace.settings;
  const laterCount = drafts.size + scheduled.length;
  const unreadConvos = channels.filter((c) => !c.muted && (c.unreadCount ?? 0) > 0).length; // chan: All unreads
  const anyUnread = channels.some((c) => (c.unreadCount ?? 0) > 0 || (c.mentionCount ?? 0) > 0);
  const hasDms = channels.some((c) => c.kind === 'dm' || c.kind === 'group_dm');
  const canNewChannel = canCreateOrRequestChannel(me.role, s);
  const canDm = canStartDirectMessage(me.role, s);
  const inviter = canInviteOrRequest(me.role, s);

  // Apps: the built-in bot's DM lives here rather than under Direct messages.
  const bot = members.find((m) => m.isBot && m.email === 'huddlebot@bots.huddle.invalid'); // not app / Workflows bots
  const botDm = bot ? channels.find((c) => c.kind === 'dm' && (c.memberIds ?? []).includes(bot.userId)) : undefined;
  async function openBot() {
    if (botDm) return nav(`/w/${wid}/c/${botDm.id}`);
    if (!bot) return nav(`/w/${wid}/reminders`);
    try {
      const r = await api.openDm(wid, [bot.userId]);
      nav(`/w/${wid}/c/${r.channel.id}`);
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
        to={`/w/${wid}/c/${c.id}`}
        className={({ isActive }) => `side-item ${isActive ? 'active' : ''} ${unread ? 'unread' : ''} ${muted ? 'muted-ch' : ''} ${isDm ? 'dm' : ''}`}
        aria-label={`${isDm ? '' : c.kind === 'private' ? 'Private channel ' : 'Channel '}${label}${isSelf ? ' (you)' : ''}${presence}${mentions && !muted ? `, ${mentions} mentions` : unread ? ', unread' : ''}`}
      >
        <span className="side-icon">
          <ChannelGlyph channel={c} size={18} presence />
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
        {mentions > 0 && !muted && <span className="side-badge">{mentions}</span>}
      </NavLink>
    );
  };

  const role = me.role === 'owner' ? 'Workspace owner' : me.role === 'admin' ? 'Workspace admin' : me.role === 'guest' ? 'Guest' : 'Member';
  const wsMenu: MenuEntry[] = [
    ...(inviter ? [{ label: `Invite people to ${workspace.name}`, icon: 'userPlus' as const, onSelect: () => openDialog('invite') }] : []),
    ...(canNewChannel ? [{ label: 'Create a channel', icon: 'hash' as const, onSelect: () => openDialog('channel') }] : []),
    ...clientMenuItems(me.role, workspace.settings, openDialog), // clients
    ...(inviter || canNewChannel ? (['sep'] as MenuEntry[]) : []),
    { label: 'Preferences', icon: 'settings', onSelect: () => openPreferences('appearance') },
    { label: 'Notification preferences', icon: 'bell', onSelect: () => openPreferences('notifications') },
    ...(isAdmin(me.role) ? [{ label: 'Workspace settings & admin', icon: 'shield' as const, onSelect: () => nav(`/w/${wid}/admin`) }] : []),
    'sep',
    { label: 'Switch or add workspaces', icon: 'layers', onSelect: () => nav('/workspaces') },
    { label: `Sign out of ${workspace.name}`, icon: 'logout', onSelect: () => (signOut(), nav('/')) },
  ];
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
  const addChannels: MenuEntry[] = [
    ...(canNewChannel ? [{ label: 'Create a new channel', icon: 'plus' as const, onSelect: () => openDialog('channel') }] : []),
    { label: 'Browse channels', icon: 'search', onSelect: () => nav(`/w/${wid}/browse`) },
  ];
  const botActive = !!botDm && loc.pathname.includes(`/c/${botDm.id}`);

  return (
    <aside className="sidebar" aria-label="Sidebar">
      <div className="side-head">
        <Menu
          label={`${workspace.name} menu`}
          className="ws-name"
          items={wsMenu}
          width={300}
          tooltip={false}
          header={
            <div className="menu-header">
              <span className="ws-badge">{workspace.name.slice(0, 2).toUpperCase()}</span>
              <div className="grow">
                <b>{workspace.name}</b>
                <span className="hint">{role}</span>
              </div>
            </div>
          }
        >
          <span className="ws-name-text">{workspace.name}</span>
          <Icon name="chevronDown" size={14} strokeWidth={2.4} />
        </Menu>
        <div className="side-head-actions">
          <Menu label="Sidebar options" className="side-head-btn" items={optionsMenu} align="end">
            <Icon name="sliders" size={16} />
          </Menu>
          {canDm && (
            <button type="button" className="side-compose" aria-label="New message" data-tooltip="New message" onClick={() => openDialog('dm')}>
              <Icon name="compose" size={16} strokeWidth={2.2} />
            </button>
          )}
        </div>
      </div>
      <div className="side-scroll">
        <ul className="side-list side-top">
          <li>
            <NavItem to={`/w/${wid}/today`} icon="sun" label="Today" count={todayCount} bold={todayCount > 0} />
          </li>
          <li>
            <NavItem to={`/w/${wid}/unreads`} icon="unread" label="All unreads" count={unreadConvos} bold={unreadConvos > 0} />
          </li>
          {s.features.threads && (
            <li>
              <NavItem to={`/w/${wid}/threads`} icon="threads" label="Threads" count={unreadThreads} bold={unreadThreads > 0} />
            </li>
          )}
          <li>
            <NavItem to={`/w/${wid}/actions`} icon="checkCircle" label="Assigned to me" count={assigned} />
          </li>
          <li>
            <NavItem to={`/w/${wid}/drafts`} icon="send" label="Drafts & sent" count={laterCount} />
          </li>
          <li>
            <NavItem to={`/w/${wid}/files`} icon="file" label="Files" />
          </li>
        </ul>

        <SidebarSections
          actions={actions}
          renderItem={item}
          hide={(c, key) => key === 'dms' && !!botDm && c.id === botDm.id}
          onNewChannel={canNewChannel ? () => openDialog('channel') : undefined}
          onNewDm={canDm ? () => openDialog('dm') : undefined}
          channelsFooter={
            me.role !== 'guest' && (
              <li>
                <Menu label="Add channels" className="side-item subtle" items={addChannels} tooltip={false}>
                  <span className="side-icon">
                    <span className="side-add">
                      <Icon name="plus" size={12} strokeWidth={2.4} />
                    </span>
                  </span>
                  <span className="side-label">Add channels</span>
                </Menu>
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
                  <span className="side-label">{inviter ? 'Add coworkers' : 'Message someone'}</span>
                </button>
              </li>
            )
          }
        />

        <div className="side-group">
          <div className="side-section">
            <span className="section-toggle static">
              <span className="section-caret">
                <Icon name="caretDown" size={12} />
              </span>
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
                <span className="side-label">Huddlebot</span>
                {!!botDm?.mentionCount && <span className="side-badge">{botDm.mentionCount}</span>}
              </button>
            </li>
          </ul>
        </div>
      </div>
      <HuddleBar />
      {actions.dialogs}
    </aside>
  );
}
