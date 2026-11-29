import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../lib/api';
import { useWorkspace } from '../state/workspace';
import { Avatar } from './Avatar';
import { ChannelGlyph } from './shell/ChannelGlyph';
import { Icon, type IconName } from './ui/Icon';

type Item = { key: string; label: string; sub?: string; icon: React.ReactNode; go: () => void | Promise<void> };

/** Ctrl/Cmd+K: jump to any channel, person or page by typing. */
export function QuickSwitcher({ onClose }: { onClose: () => void }) {
  const { wid, channels, members, me, channelLabel, online } = useWorkspace();
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);

  const items = useMemo<Item[]>(() => {
    const ql = q.toLowerCase().replace(/^#/, '');
    const out: Item[] = [];
    for (const c of channels) {
      const label = channelLabel(c);
      if (label.toLowerCase().includes(ql))
        out.push({
          key: c.id,
          label,
          sub: (c.unreadCount ?? 0) > 0 ? `${c.unreadCount} unread` : undefined,
          icon: <ChannelGlyph channel={c} size={18} presence />,
          go: () => nav(`/w/${wid}/c/${c.id}`),
        });
    }
    for (const m of members) {
      if (m.deactivated || m.userId === me.userId) continue;
      if (!m.displayName.toLowerCase().includes(ql) && !m.email.includes(ql)) continue;
      out.push({
        key: m.userId,
        label: m.displayName,
        sub: m.title || m.email,
        icon: <Avatar name={m.displayName} url={m.avatarUrl} id={m.userId} size={20} online={online.has(m.userId)} />,
        go: async () => {
          const r = await api.openDm(wid, [m.userId]);
          nav(`/w/${wid}/c/${r.channel.id}`);
        },
      });
    }
    const pages: [string, string, IconName][] = [
      ['Direct messages', 'dms', 'message'],
      ['Activity', 'activity', 'bell'],
      ['Later', 'saved', 'bookmark'],
      ['Threads', 'threads', 'threads'],
      ['Drafts & sent', 'drafts', 'send'],
      ['Files', 'files', 'file'],
      ['People & groups', 'people', 'users'],
      ['Browse channels', 'browse', 'hash'],
    ];
    for (const [l, p, i] of pages) if (l.toLowerCase().includes(ql)) out.push({ key: p, label: l, icon: <Icon name={i} />, go: () => nav(`/w/${wid}/${p}`) });
    if (q.trim()) out.push({ key: 'search', label: `Search messages for “${q}”`, icon: <Icon name="search" />, go: () => nav(`/w/${wid}/search?q=${encodeURIComponent(q)}`) });
    return out.slice(0, 12);
  }, [q, channels, members, me.userId, channelLabel, nav, wid, online]);

  async function choose(i: Item) {
    onClose();
    await i.go();
  }

  return (
    <div className="modal-backdrop top" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="switcher" role="dialog" aria-label="Jump to">
        <label className="switcher-input">
          <Icon name="search" size={18} />
          <input
          autoFocus
          aria-label="Jump to"
          role="combobox"
          aria-expanded="true"
          aria-controls="switcher-list"
          aria-activedescendant={items[sel] ? `sw-${sel}` : undefined}
          placeholder="Jump to a channel, person or page…"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setSel(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') onClose();
            else if (e.key === 'ArrowDown') {
              e.preventDefault();
              setSel((s) => Math.min(s + 1, items.length - 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setSel((s) => Math.max(s - 1, 0));
            } else if (e.key === 'Enter' && items[sel]) choose(items[sel]);
          }}
        />
        </label>
        <ul id="switcher-list" role="listbox" aria-label="Results">
          {items.map((it, i) => (
            <li key={it.key} id={`sw-${i}`} role="option" aria-selected={i === sel} className={i === sel ? 'sel' : ''} onMouseEnter={() => setSel(i)} onClick={() => choose(it)}>
              <span className="sw-icon">{it.icon}</span>
              <span className="grow">{it.label}</span>
              {it.sub && <span className="muted small">{it.sub}</span>}
            </li>
          ))}
          {items.length === 0 && <li className="muted">No matches</li>}
        </ul>
        <div className="switcher-foot muted small">
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd> to navigate
          </span>
          <span>
            <kbd>Enter</kbd> to open
          </span>
          <span>
            <kbd>Esc</kbd> to close
          </span>
        </div>
      </div>
    </div>
  );
}
