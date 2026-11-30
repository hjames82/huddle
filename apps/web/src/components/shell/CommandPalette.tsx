import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { visits } from './visits';
import { canCreateOrRequestChannel, canInviteOrRequest, canStartDirectMessage, isAdmin } from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { loadRecent, pushRecent } from '../../lib/recentSearches';
import { useMarkAllRead } from '../../lib/useMarkAllRead';
import { useWorkspace } from '../../state/workspace';
import { useAuth } from '../../state/auth';
import { useNotify } from '../../state/notify';
import { useShell, type PaletteMode } from '../../state/shell';
import { useAppearance } from '../../state/appearance';
import { Avatar } from '../Avatar';
import { ChannelGlyph } from './ChannelGlyph';
import { Icon, type IconName } from '../ui/Icon';
import { useToast } from '../ui/Toast';
import { MOD_KEY } from './NavPane';

type Group = 'Conversations' | 'People' | 'Go to' | 'Commands' | 'Search';
interface Entry {
  key: string;
  group: Group;
  label: ReactNode;
  /** Text matched against the query. */
  text: string;
  sub?: string;
  hint?: string;
  icon: ReactNode;
  go: () => void | Promise<void>;
}

const ADMIN_TABS: [string, string][] = [
  ['overview', 'Overview'],
  ['members', 'Members'],
  ['channels', 'Spaces & channels'],
  ['policies', 'Policies'],
  ['security', 'Security & SSO'],
  ['requests', 'Requests'],
  ['audit', 'Audit log'],
];

const ic = (name: IconName) => <Icon name={name} size={17} />;

/**
 * v2 "Jump to anything" (Cmd/Ctrl+K): the primary way around — conversations, people, pages
 * and commands (new message, set a status, go to admin…), plus message search.
 */
export function CommandPalette({ mode, onClose }: { mode: PaletteMode; onClose: () => void }) {
  const { wid, workspace, channels, members, me, channelLabel, online } = useWorkspace();
  const { user, signOut } = useAuth();
  const { openPreferences } = useNotify();
  const { openDialog } = useShell();
  const { prefs, update, resolvedMode } = useAppearance();
  const markAllRead = useMarkAllRead();
  const toast = useToast();
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);
  const base = `/w/${wid}`;
  const s = workspace.settings;

  const search = (term: string) => {
    const v = term.trim();
    if (!v) return nav(`${base}/search`);
    pushRecent(wid, v);
    nav(`${base}/search?q=${encodeURIComponent(v)}`);
  };

  const all = useMemo<Entry[]>(() => {
    const out: Entry[] = [];
    const order = [...channels].sort((a, b) => {
      const va = visits.indexOf(a.id);
      const vb = visits.indexOf(b.id);
      const ua = (a.unreadCount ?? 0) > 0 && !a.muted ? 0 : 1;
      const ub = (b.unreadCount ?? 0) > 0 && !b.muted ? 0 : 1;
      if (ua !== ub) return ua - ub;
      return (va < 0 ? 999 : va) - (vb < 0 ? 999 : vb);
    });
    for (const c of order) {
      const label = channelLabel(c);
      const isRoom = c.kind === 'public' || c.kind === 'private';
      out.push({
        key: `c:${c.id}`,
        group: 'Conversations',
        label,
        text: `${label} ${c.topic ?? ''}`,
        sub: (c.unreadCount ?? 0) > 0 ? `${c.unreadCount} unread` : isRoom ? c.topic || undefined : undefined,
        icon: <ChannelGlyph channel={c} size={22} presence tile />,
        go: () => nav(`${base}/c/${c.id}`),
      });
    }
    for (const m of members) {
      if (m.deactivated || m.userId === me.userId) continue;
      out.push({
        key: `u:${m.userId}`,
        group: 'People',
        label: m.displayName,
        text: `${m.displayName} ${m.email} ${m.title ?? ''}`,
        sub: m.title || m.email,
        icon: <Avatar name={m.displayName} url={m.avatarUrl} id={m.userId} size={22} online={online.has(m.userId)} />,
        go: async () => {
          const r = await api.openDm(wid, [m.userId]);
          nav(`${base}/c/${r.channel.id}`);
        },
      });
    }
    const pages: [string, string, IconName][] = [
      ['Today', 'today', 'sun'],
      ['Actions assigned to me', 'actions', 'checkCircle'],
      ['Threads', 'threads', 'threads'],
      ['Drafts & sent', 'drafts', 'edit'],
      ['All unreads', 'unreads', 'unread'],
      ['Mentions & activity', 'activity', 'at'],
      ['Later (saved)', 'saved', 'bookmark'],
      ['Reminders', 'reminders', 'alarm'],
      ['Direct messages', 'dms', 'message'],
      ['Files', 'files', 'file'],
      ['Canvases & lists', 'canvases', 'layers'],
      ['Workflows', 'workflows', 'flow'],
      ['Apps', 'apps', 'apps'],
      ['People & groups', 'people', 'users'],
      ...(me.role !== 'guest' ? ([['Browse spaces', 'browse', 'hash']] as [string, string, IconName][]) : []),
      ['Search', 'search', 'search'],
    ];
    for (const [l, p, i] of pages) out.push({ key: `p:${p}`, group: 'Go to', label: l, text: l, icon: ic(i), go: () => nav(`${base}/${p}`) });
    if (isAdmin(me.role))
      for (const [t, l] of ADMIN_TABS) out.push({ key: `a:${t}`, group: 'Go to', label: `Admin · ${l}`, text: `admin ${l} settings`, icon: ic('shield'), go: () => nav(`${base}/admin/${t}`) });
    if (user?.isPlatformAdmin) out.push({ key: 'p:platform', group: 'Go to', label: 'Platform console', text: 'platform console admin', icon: ic('globe'), go: () => nav('/platform') });
    out.push({ key: 'p:developers', group: 'Go to', label: 'Developer docs', text: 'developers api docs', icon: ic('code'), go: () => nav('/developers') });

    const cmd = (key: string, label: string, icon: IconName, go: () => void, hint?: string, extra = '') => out.push({ key: `k:${key}`, group: 'Commands', label, text: `${label} ${extra}`, icon: ic(icon), go, hint });
    if (canStartDirectMessage(me.role, s)) cmd('dm', 'New message', 'compose', () => openDialog('dm'), undefined, 'dm direct write compose conversation');
    if (canCreateOrRequestChannel(me.role, s)) cmd('channel', 'Create a space', 'hash', () => openDialog('channel'), undefined, 'new channel');
    if (canInviteOrRequest(me.role, s)) cmd('invite', 'Invite people', 'userPlus', () => openDialog('invite'), undefined, 'add coworkers');
    cmd('status', me.statusText || me.statusEmoji ? 'Change your status' : 'Set a status', 'smile', () => openDialog('profile'), undefined, 'status emoji profile');
    cmd(
      'away',
      me.manualAway ? 'Set yourself as active' : 'Set yourself as away',
      me.manualAway ? 'sun' : 'moon',
      () =>
        void api
          .updateAvailability(wid, { manualAway: !me.manualAway })
          .then(() => toast(me.manualAway ? "You're active" : "You're set to away"))
          .catch((e) => toast(errMsg(e), 'error')),
      undefined,
      'presence availability',
    );
    cmd('prefs', 'Preferences', 'settings', () => openPreferences('appearance'), `${MOD_KEY} ,`, 'settings appearance theme look');
    cmd('notif', 'Notification preferences', 'bell', () => openPreferences('notifications'), undefined, 'mute sounds email');
    cmd(
      'mode',
      resolvedMode === 'dark' ? 'Switch to light mode' : 'Switch to dark mode',
      resolvedMode === 'dark' ? 'sun' : 'moon',
      () => void update({ colorMode: resolvedMode === 'dark' ? 'light' : 'dark' }).catch(() => {}),
      undefined,
      'theme appearance colour color',
    );
    cmd('density', prefs.density === 'compact' ? 'Use comfortable density' : 'Use compact density', 'sliders', () => void update({ density: prefs.density === 'compact' ? 'comfortable' : 'compact' }).catch(() => {}), undefined, 'appearance spacing');
    cmd(
      'read',
      'Mark all as read',
      'check',
      () =>
        void markAllRead()
          .then(() => toast('All conversations marked as read', 'success'))
          .catch((e) => toast(errMsg(e), 'error')),
      'Shift Esc',
      'unread clear',
    );
    cmd('keys', 'Keyboard shortcuts', 'keyboard', () => window.dispatchEvent(new Event('huddle:shortcuts')), `${MOD_KEY} /`, 'help hotkeys');
    if (isAdmin(me.role)) cmd('admin', 'Go to admin console', 'shield', () => nav(`${base}/admin`), undefined, 'settings workspace');
    cmd('signout', `Sign out of ${workspace.name}`, 'logout', () => (signOut(), nav('/')), undefined, 'log out');
    return out;
  }, [channels, members, me, channelLabel, online, wid, base, s, user, openDialog, openPreferences, update, prefs.density, resolvedMode, markAllRead, toast, nav, signOut, workspace.name]);

  const items = useMemo<Entry[]>(() => {
    const ql = q.trim().toLowerCase().replace(/^[#@>]/, '');
    const commandsOnly = q.trim().startsWith('>');
    const searchEntry: Entry = {
      key: 'search',
      group: 'Search',
      label: q.trim() ? (
        <>
          Search messages for <b>“{q.trim()}”</b>
        </>
      ) : (
        'Search messages, files and people'
      ),
      text: q,
      hint: 'Enter',
      icon: ic('search'),
      go: () => search(q),
    };
    if (!ql) {
      if (mode === 'search') {
        const recent = loadRecent(wid).slice(0, 6);
        return [searchEntry, ...recent.map((r) => ({ key: `r:${r}`, group: 'Search' as const, label: r, text: r, icon: ic('clock'), go: () => search(r) }))];
      }
      if (commandsOnly) return all.filter((e) => e.group === 'Commands');
      const convos = all.filter((e) => e.group === 'Conversations').slice(0, 6);
      const cmds = all.filter((e) => e.group === 'Commands').slice(0, 6);
      return [...convos, ...cmds];
    }
    const words = ql.split(/\s+/);
    const score = (e: Entry) => {
      const t = e.text.toLowerCase();
      if (!words.every((w) => t.includes(w))) return -1;
      const lbl = (typeof e.label === 'string' ? e.label : e.text).toLowerCase();
      return (lbl.startsWith(ql) ? 0 : lbl.includes(ql) ? 1 : 2) + (e.group === 'Commands' ? 0.5 : 0);
    };
    const pool = commandsOnly ? all.filter((e) => e.group === 'Commands') : all;
    const per: Record<string, number> = {};
    const hits = pool
      .map((e) => [e, score(e)] as const)
      .filter(([, sc]) => sc >= 0)
      .sort((a, b) => a[1] - b[1])
      .map(([e]) => e)
      .filter((e) => (per[e.group] = (per[e.group] ?? 0) + 1) <= (e.group === 'Commands' ? 6 : 5));
    const GROUPS: Group[] = ['Conversations', 'People', 'Commands', 'Go to'];
    const grouped = GROUPS.flatMap((g) => hits.filter((e) => e.group === g));
    if (commandsOnly) return grouped;
    return mode === 'search' || !grouped.length ? [searchEntry, ...grouped] : [...grouped, searchEntry];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, all, mode, wid]);

  useEffect(() => setSel(0), [q]);
  useEffect(() => {
    listRef.current?.querySelector(`#cp-${sel}`)?.scrollIntoView({ block: 'nearest' });
  }, [sel]);

  async function choose(e: Entry) {
    onClose();
    try {
      await e.go();
    } catch (err) {
      toast(errMsg(err), 'error');
    }
  }

  let last: Group | null = null;
  return (
    <div className="modal-backdrop top palette-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="switcher palette" role="dialog" aria-label={mode === 'search' ? 'Search' : 'Jump to anything'}>
        <label className="switcher-input">
          <Icon name="search" size={18} />
          <input
            autoFocus
            aria-label={mode === 'search' ? 'Search' : 'Jump to anything'}
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={items[sel] ? `cp-${sel}` : undefined}
            placeholder={mode === 'search' ? 'Search messages, files and people…' : 'Jump to a space, person or page — or type > for commands'}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
              else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSel((v) => Math.min(v + 1, items.length - 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSel((v) => Math.max(v - 1, 0));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                if (items[sel]) void choose(items[sel]);
              }
            }}
          />
          <kbd>Esc</kbd>
        </label>
        <ul id="palette-list" ref={listRef} role="listbox" aria-label="Results">
          {items.map((it, i) => {
            const head = it.group !== last ? it.group : null;
            last = it.group;
            return (
              <li key={it.key} role="presentation" className="cp-li">
                {head && head !== 'Search' && (
                  <div className="cp-group" role="presentation">
                    {head === 'Conversations' && !q.trim() ? 'Recent & unread' : head}
                  </div>
                )}
                <div id={`cp-${i}`} role="option" aria-selected={i === sel} className={`cp-item ${i === sel ? 'sel' : ''}`} onMouseMove={() => sel !== i && setSel(i)} onClick={() => void choose(it)}>
                  <span className="sw-icon">{it.icon}</span>
                  <span className="cp-label">{it.label}</span>
                  {it.sub && <span className="cp-sub">{it.sub}</span>}
                  {it.hint && <kbd className="cp-hint">{it.hint}</kbd>}
                </div>
              </li>
            );
          })}
          {items.length === 0 && <li className="muted cp-empty">No matches</li>}
        </ul>
        <div className="switcher-foot muted small">
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd> move
          </span>
          <span>
            <kbd>Enter</kbd> open
          </span>
          <span>
            <kbd>&gt;</kbd> commands only
          </span>
          <span className="grow" />
          <span>
            <kbd>{MOD_KEY}</kbd> <kbd>Shift</kbd> <kbd>F</kbd> search
          </span>
        </div>
      </div>
    </div>
  );
}
