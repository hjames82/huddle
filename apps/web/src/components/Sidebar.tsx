import { useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { canCreateChannel, canInvite, canStartDirectMessage, isAdmin, type Channel } from '@huddle/shared';
import { useWorkspace } from '../state/workspace';
import { useAuth } from '../state/auth';
import { Avatar } from './Avatar';
import { NewChannelModal, NewDmModal, InviteModal } from './Dialogs';
import { ProfileModal } from './ProfileModal';
import { useThreads } from '../state/threads';
import { useMarkAllRead } from '../lib/useMarkAllRead';
import { AvailabilityMenu } from './Availability';
import { draftKey, useCommands } from '../state/commands';

export function Sidebar({ onOpenSwitcher }: { onOpenSwitcher: () => void }) {
  const { wid, workspace, me, channels, channelLabel, online, memberMap } = useWorkspace();
  const { user } = useAuth();
  const nav = useNavigate();
  const { drafts, scheduled, reminders } = useCommands();
  const laterCount = drafts.size + scheduled.length;
  const dueReminders = reminders.filter((r) => r.status === 'fired').length;
  const [dialog, setDialog] = useState<'channel' | 'dm' | 'invite' | 'profile' | null>(null);
  const [collapsed, setCollapsed] = useState<{ ch?: boolean; dm?: boolean }>({});
  const s = workspace.settings;
  const { unreadThreads } = useThreads();
  const markAllRead = useMarkAllRead();
  const anyUnread = channels.some((c) => (c.unreadCount ?? 0) > 0 || (c.mentionCount ?? 0) > 0);

  const rooms = channels.filter((c) => c.kind === 'public' || c.kind === 'private');
  const dms = channels
    .filter((c) => c.kind === 'dm' || c.kind === 'group_dm')
    .sort((a, b) => (b.unreadCount ?? 0) - (a.unreadCount ?? 0) || channelLabel(a).localeCompare(channelLabel(b)));
  const canNewChannel = canCreateChannel(me.role, 'public', s) || canCreateChannel(me.role, 'private', s);

  const item = (c: Channel) => {
    const unread = (c.unreadCount ?? 0) > 0 && !c.muted;
    const mentions = c.mentionCount ?? 0;
    const isDm = c.kind === 'dm' || c.kind === 'group_dm';
    const other = isDm ? (c.memberIds ?? []).find((id) => id !== user?.id) : undefined;
    return (
      <li key={c.id}>
        <NavLink to={`/w/${wid}/c/${c.id}`} className={({ isActive }) => `side-item ${isActive ? 'active' : ''} ${unread ? 'unread' : ''} ${c.muted ? 'muted-ch' : ''}`}>
          <span className="side-icon">
            {isDm ? (
              c.kind === 'group_dm' ? (
                '👥'
              ) : (
                <Avatar name={memberMap.get(other ?? user?.id ?? '')?.displayName ?? '?'} url={memberMap.get(other ?? '')?.avatarUrl} id={other ?? user?.id} size={18} online={online.has(other ?? user?.id ?? '')} />
              )
            ) : c.kind === 'private' ? (
              '🔒'
            ) : (
              '#'
            )}
          </span>
          <span className="side-label">{channelLabel(c)}</span>
          {drafts.has(draftKey(c.id)) && (
            <span className="draft-pencil" title="You have an unsent draft" aria-label="Draft">
              ✎
            </span>
          )}
          {mentions > 0 && !c.muted && <span className="badge">{mentions}</span>}
        </NavLink>
      </li>
    );
  };

  return (
    <nav className="sidebar" aria-label="Workspace navigation">
      <div className="side-head">
        <button className="ws-name" onClick={() => setDialog('profile')} title="Your profile and status">
          <span>{workspace.name}</span>
          <span className="muted small">
            {me.statusEmoji} {me.statusText || me.displayName}
          </span>
        </button>
        <AvailabilityMenu />
        <button className="icon-btn" onClick={onOpenSwitcher} title="Jump to… (Ctrl+K)" aria-label="Jump to">
          ⌕
        </button>
      </div>
      <button className="jump" onClick={onOpenSwitcher}>
        <span>Jump to…</span>
        <kbd>Ctrl K</kbd>
      </button>
      <ul className="side-list">
        {s.features.threads && (
          <li>
            <NavLink to={`/w/${wid}/threads`} className={({ isActive }) => `side-item ${isActive ? 'active' : ''} ${unreadThreads ? 'unread' : ''}`}>
              <span className="side-icon">🧵</span>
              <span className="side-label">Threads</span>
              {unreadThreads > 0 && (
                <span className="badge soft" aria-label={`${unreadThreads} threads with new replies`}>
                  {unreadThreads}
                </span>
              )}
            </NavLink>
          </li>
        )}
        <li>
          <NavLink to={`/w/${wid}/activity`} className={({ isActive }) => `side-item ${isActive ? 'active' : ''}`}>
            <span className="side-icon">🔔</span>
            <span className="side-label">Activity</span>
          </NavLink>
        </li>
        <li>
          <NavLink to={`/w/${wid}/saved`} className={({ isActive }) => `side-item ${isActive ? 'active' : ''}`}>
            <span className="side-icon">★</span>
            <span className="side-label">Saved</span>
          </NavLink>
        </li>
        <li>
          <NavLink to={`/w/${wid}/drafts`} className={({ isActive }) => `side-item ${isActive ? 'active' : ''}`}>
            <span className="side-icon">✎</span>
            <span className="side-label">Drafts & sent</span>
            {laterCount > 0 && <span className="count">{laterCount}</span>}
          </NavLink>
        </li>
        <li>
          <NavLink to={`/w/${wid}/reminders`} className={({ isActive }) => `side-item ${isActive ? 'active' : ''}`}>
            <span className="side-icon">⏰</span>
            <span className="side-label">Reminders</span>
            {dueReminders > 0 && <span className="badge">{dueReminders}</span>}
          </NavLink>
        </li>
        <li>
          <NavLink to={`/w/${wid}/search`} className={({ isActive }) => `side-item ${isActive ? 'active' : ''}`}>
            <span className="side-icon">🔍</span>
            <span className="side-label">Search</span>
          </NavLink>
        </li>
        <li>
          <NavLink to={`/w/${wid}/people`} className={({ isActive }) => `side-item ${isActive ? 'active' : ''}`}>
            <span className="side-icon">👤</span>
            <span className="side-label">People</span>
          </NavLink>
        </li>
        {isAdmin(me.role) && (
          <li>
            <NavLink to={`/w/${wid}/admin`} className={({ isActive }) => `side-item ${isActive ? 'active' : ''}`}>
              <span className="side-icon">⚙</span>
              <span className="side-label">Admin</span>
            </NavLink>
          </li>
        )}
      </ul>

      <div className="side-section">
        <button className="section-toggle" onClick={() => setCollapsed((c) => ({ ...c, ch: !c.ch }))} aria-expanded={!collapsed.ch}>
          {collapsed.ch ? '▸' : '▾'} Channels
        </button>
        {anyUnread && (
          <button className="icon-btn sm" onClick={() => markAllRead().catch(() => {})} title="Mark all as read (Shift+Esc)" aria-label="Mark all as read">
            ✓
          </button>
        )}
        {canNewChannel && (
          <button className="icon-btn sm" onClick={() => setDialog('channel')} title="Create a channel" aria-label="Create a channel">
            ＋
          </button>
        )}
      </div>
      {!collapsed.ch && (
        <ul className="side-list">
          {rooms.map(item)}
          {me.role !== 'guest' && (
            <li>
              <button className="side-item subtle" onClick={() => nav(`/w/${wid}/browse`)}>
                <span className="side-icon">⊕</span>
                <span className="side-label">Browse channels</span>
              </button>
            </li>
          )}
        </ul>
      )}

      <div className="side-section">
        <button className="section-toggle" onClick={() => setCollapsed((c) => ({ ...c, dm: !c.dm }))} aria-expanded={!collapsed.dm}>
          {collapsed.dm ? '▸' : '▾'} Direct messages
        </button>
        {canStartDirectMessage(me.role, s) && (
          <button className="icon-btn sm" onClick={() => setDialog('dm')} title="New message" aria-label="New direct message">
            ＋
          </button>
        )}
      </div>
      {!collapsed.dm && (
        <ul className="side-list">
          {dms.map(item)}
          {dms.length === 0 && canStartDirectMessage(me.role, s) && (
            <li>
              <button className="side-item subtle" onClick={() => setDialog('dm')}>
                <span className="side-icon">✉</span>
                <span className="side-label">Message someone</span>
              </button>
            </li>
          )}
        </ul>
      )}

      {canInvite(me.role, s) && (
        <button className="btn invite-btn" onClick={() => setDialog('invite')}>
          ＋ Invite people
        </button>
      )}

      {dialog === 'channel' && <NewChannelModal onClose={() => setDialog(null)} />}
      {dialog === 'dm' && <NewDmModal onClose={() => setDialog(null)} />}
      {dialog === 'invite' && <InviteModal onClose={() => setDialog(null)} />}
      {dialog === 'profile' && <ProfileModal onClose={() => setDialog(null)} />}
    </nav>
  );
}
