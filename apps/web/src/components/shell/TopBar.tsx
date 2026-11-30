import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useNavigationType, useSearchParams } from 'react-router-dom';
import { SHORTCUTS, type Channel } from '@huddle/shared';
import { api } from '../../lib/api';
import { loadRecent, pushRecent, saveRecent } from '../../lib/recentSearches';
import { useWorkspace } from '../../state/workspace';
import { useShell } from '../../state/shell';
import { Avatar } from '../Avatar';
import { Icon } from '../ui/Icon';
import { Menu, type MenuEntry } from '../ui/Menu';
import { Modal } from '../Modal';
import { ChannelGlyph } from './ChannelGlyph';
import { AskAiButton } from '../mcp/AskAi';

const PAGE_LABELS: Record<string, string> = {
  threads: 'Threads',
  activity: 'Activity',
  saved: 'Later',
  drafts: 'Drafts & sent',
  reminders: 'Reminders',
  search: 'Search',
  people: 'People & groups',
  files: 'Files',
  browse: 'Browse channels',
  admin: 'Admin',
  dms: 'Direct messages',
};

/** Back / forward state from React Router's history index (`history.state.idx`). */
function useHistoryNav() {
  const loc = useLocation();
  const type = useNavigationType();
  const max = useRef(0);
  const idx: number = (typeof window !== 'undefined' ? (window.history.state?.idx as number | undefined) : undefined) ?? 0;
  if (type === 'PUSH') max.current = idx;
  else if (idx > max.current) max.current = idx;
  void loc;
  return { canBack: idx > 0, canForward: idx < max.current };
}

/** The dark bar across the top: history navigation, workspace search, help. */
export function TopBar() {
  const { wid, workspace, channels, channelLabel } = useWorkspace();
  const nav = useNavigate();
  const loc = useLocation();
  const { canBack, canForward } = useHistoryNav();
  const { setDrawerOpen } = useShell();
  const [visits, setVisits] = useState<{ path: string; label: string; channel?: Channel }[]>([]);
  const [help, setHelp] = useState(false);

  // Remember where you've been for the history menu.
  useEffect(() => {
    const m = /^\/w\/[^/]+\/(c\/([^/]+)|([a-z]+))/.exec(loc.pathname);
    if (!m) return;
    const ch = m[2] ? channels.find((c) => c.id === m[2]) : undefined;
    const label = ch ? channelLabel(ch) : m[3] ? PAGE_LABELS[m[3]] : undefined;
    if (!label) return;
    const path = ch ? `/w/${wid}/c/${ch.id}` : loc.pathname;
    setVisits((l) => [{ path, label, channel: ch }, ...l.filter((v) => v.path !== path)].slice(0, 12));
  }, [loc.pathname, channels, channelLabel, wid]);

  const historyItems: MenuEntry[] = visits.length
    ? [{ heading: 'Recently viewed' }, ...visits.map((v) => ({ label: v.channel && (v.channel.kind === 'public' || v.channel.kind === 'private') ? `#${v.label}` : v.label, onSelect: () => nav(v.path) }))]
    : [{ label: 'Nothing yet', disabled: true }];

  return (
    <header className="topbar">
      <div className="topbar-left">
        <button type="button" className="tb-btn tb-menu" aria-label="Open navigation" onClick={() => setDrawerOpen(true)}>
          <Icon name="menu" size={18} />
        </button>
        <button type="button" className="tb-btn" aria-label="Back" data-tooltip="Back" data-tooltip-below disabled={!canBack} onClick={() => nav(-1)}>
          <Icon name="back" />
        </button>
        <button type="button" className="tb-btn" aria-label="Forward" data-tooltip="Forward" data-tooltip-below disabled={!canForward} onClick={() => nav(1)}>
          <Icon name="forward" />
        </button>
        <Menu label="History" className="tb-btn" items={historyItems} tooltip={false}>
          <Icon name="history" />
        </Menu>
      </div>
      <div className="topbar-center">
        <SearchBox key={wid} wid={wid} name={workspace.name} />
      </div>
      <div className="topbar-right">
        <AskAiButton />
        <Menu
          label="Help"
          className="tb-btn"
          align="end"
          tooltip={false}
          items={[
            { label: 'Keyboard shortcuts', icon: 'keyboard', hint: 'Ctrl /', onSelect: () => setHelp(true) },
            { label: 'Search tips', icon: 'search', onSelect: () => nav(`/w/${wid}/search`) },
          ]}
        >
          <Icon name="help" />
        </Menu>
      </div>
      {help && <ShortcutsModal onClose={() => setHelp(false)} />}
      <ShortcutsHotkey onOpen={() => setHelp(true)} />
    </header>
  );
}

function ShortcutsHotkey({ onOpen }: { onOpen: () => void }) {
  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === '/') {
        e.preventDefault();
        onOpen();
      }
    };
    window.addEventListener('keydown', f);
    return () => window.removeEventListener('keydown', f);
  }, [onOpen]);
  return null;
}

const mod = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';

export function ShortcutsModal({ onClose }: { onClose: () => void }) {
  // chan: one registry (shared SHORTCUTS) for the bindings and this list.
  const groups = SHORTCUT_GROUPS.map((g) => [g, SHORTCUTS.filter((x) => x.group === g)] as const);
  return (
    <Modal title="Keyboard shortcuts" onClose={onClose} size="lg">
      <div className="shortcut-groups">
        {groups.map(([g, rows]) => (
          <section key={g} aria-label={g}>
            <h3 className="shortcut-group">{g}</h3>
            <dl className="shortcuts">
              {rows.map((r) => (
                <div key={r.id} className="shortcut-row">
                  <dt>{r.label}</dt>
                  <dd>
                    {r.keys.map((k) => (
                      <kbd key={k}>{k === 'Mod' ? mod : k === 'Alt' && mod === '⌘' ? '⌥' : k}</kbd>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
      <p className="hint">Shortcuts that type text (like ↑ and Esc) only work when the message box is empty or not focused. Some browsers keep a few combinations for themselves.</p>
    </Modal>
  );
}

const SHORTCUT_GROUPS = ['Navigation', 'Messages', 'Formatting', 'Help'] as const;

type Option = { key: string; icon: React.ReactNode; label: React.ReactNode; sub?: string; go: () => void };

/** "Search <workspace>": recent searches when empty, quick channel/people matches as you type. */
function SearchBox({ wid, name }: { wid: string; name: string }) {
  const { channels, members, me, channelLabel, online } = useWorkspace();
  const nav = useNavigate();
  const loc = useLocation();
  const [params] = useSearchParams();
  const onSearchPage = loc.pathname.endsWith('/search');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState(0);
  const [recent, setRecent] = useState<string[]>(() => loadRecent(wid));
  const input = useRef<HTMLInputElement>(null);
  const wrap = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (onSearchPage) setQ(params.get('q') ?? '');
  }, [onSearchPage, params]);

  // Ctrl/Cmd+Shift+F focuses search.
  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        input.current?.focus();
      }
    };
    window.addEventListener('keydown', f);
    return () => window.removeEventListener('keydown', f);
  }, []);

  useEffect(() => {
    if (!open) return;
    setRecent(loadRecent(wid));
    const down = (e: MouseEvent) => !wrap.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', down);
    return () => document.removeEventListener('mousedown', down);
  }, [open, wid]);

  function search(term: string) {
    const v = term.trim();
    if (!v) return;
    setRecent(pushRecent(wid, v));
    setOpen(false);
    input.current?.blur();
    nav(`/w/${wid}/search?q=${encodeURIComponent(v)}`);
  }

  const options = useMemo<Option[]>(() => {
    const ql = q.trim().toLowerCase().replace(/^[#@]/, '');
    if (!ql) return recent.map((r) => ({ key: `r:${r}`, icon: <Icon name="clock" />, label: r, go: () => search(r) }));
    const out: Option[] = [{ key: 'search', icon: <Icon name="search" />, label: <>Search for <b>“{q.trim()}”</b></>, go: () => search(q) }];
    const rooms = channels.filter((c) => (c.kind === 'public' || c.kind === 'private') && c.name.includes(ql)).slice(0, 4);
    for (const c of rooms) out.push({ key: c.id, icon: <ChannelGlyph channel={c} size={20} />, label: c.name, sub: c.topic || undefined, go: () => (setOpen(false), nav(`/w/${wid}/c/${c.id}`)) });
    const people = members.filter((m) => !m.deactivated && (m.displayName.toLowerCase().includes(ql) || m.email.toLowerCase().startsWith(ql))).slice(0, 4);
    for (const m of people)
      out.push({
        key: m.userId,
        icon: <Avatar name={m.displayName} url={m.avatarUrl} id={m.userId} size={20} online={online.has(m.userId)} />,
        label: m.userId === me.userId ? `${m.displayName} (you)` : m.displayName,
        sub: m.title || undefined,
        go: async () => {
          setOpen(false);
          const r = await api.openDm(wid, [m.userId]);
          nav(`/w/${wid}/c/${r.channel.id}`);
        },
      });
    const dms = channels.filter((c) => c.kind === 'group_dm' && channelLabel(c).toLowerCase().includes(ql)).slice(0, 2);
    for (const c of dms) out.push({ key: c.id, icon: <ChannelGlyph channel={c} size={20} />, label: channelLabel(c), go: () => (setOpen(false), nav(`/w/${wid}/c/${c.id}`)) });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, recent, channels, members, online]);

  useEffect(() => setSel(0), [q]);

  return (
    <div className={`tb-search ${open ? 'open' : ''}`} ref={wrap}>
      <label className="tb-search-box">
        <Icon name="search" size={14} />
        <span className="sr-only">Search {name}</span>
        <input
          ref={input}
          type="search"
          role="combobox"
          aria-expanded={open}
          aria-controls="tb-search-list"
          aria-activedescendant={open && options[sel] ? `tbs-${sel}` : undefined}
          aria-autocomplete="list"
          placeholder={`Search ${name}`}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setOpen(false);
              input.current?.blur();
            } else if (e.key === 'ArrowDown') {
              e.preventDefault();
              setOpen(true);
              setSel((s) => Math.min(s + 1, options.length - 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setSel((s) => Math.max(s - 1, 0));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              if (open && options[sel]) options[sel].go();
              else search(q);
            }
          }}
        />
        {q && (
          <button type="button" className="tb-search-clear" aria-label="Clear search" onMouseDown={(e) => e.preventDefault()} onClick={() => (setQ(''), input.current?.focus())}>
            <Icon name="close" size={12} />
          </button>
        )}
      </label>
      {open && (
        <div className="tb-search-pop">
          {!q.trim() && (
            <div className="tbs-head">
              <span>{recent.length ? 'Recent searches' : 'Search messages, files, channels and people'}</span>
              {recent.length > 0 && (
                <button type="button" className="link small" onMouseDown={(e) => e.preventDefault()} onClick={() => (saveRecent(wid, []), setRecent([]))}>
                  Clear
                </button>
              )}
            </div>
          )}
          <ul id="tb-search-list" role="listbox" aria-label="Search suggestions">
            {options.map((o, i) => (
              <li
                key={o.key}
                id={`tbs-${i}`}
                role="option"
                aria-selected={i === sel}
                className={i === sel ? 'sel' : ''}
                onMouseEnter={() => setSel(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => o.go()}
              >
                <span className="tbs-icon">{o.icon}</span>
                <span className="tbs-label">{o.label}</span>
                {o.sub && <span className="tbs-sub">{o.sub}</span>}
              </li>
            ))}
          </ul>
          {!q.trim() && (
            <div className="tbs-tips">
              Try <code>from:@ada</code> <code>in:#design</code> <code>has:file</code> <code>before:2026-01-01</code>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

