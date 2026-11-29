import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { buildSidebar, type Channel, type SidebarGroup, type SidebarItemPref, type SidebarState } from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { useWorkspace } from '../state/workspace';
import { usePeople } from '../state/people';

interface MenuItem {
  label: string;
  onSelect: () => void;
  checked?: boolean;
  danger?: boolean;
  disabled?: boolean;
}

/** A small accessible popover menu (Escape / outside click closes, arrow keys move). */
export function PopMenu({ label, icon = '⋯', items, className = '' }: { label: string; icon?: ReactNode; items: (MenuItem | 'sep' | { heading: string })[]; className?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', key);
    ref.current?.querySelector<HTMLButtonElement>('[role=menuitem]:not(:disabled)')?.focus();
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', key);
    };
  }, [open]);
  function onKey(e: React.KeyboardEvent) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const all = [...(ref.current?.querySelectorAll<HTMLButtonElement>('[role=menuitem]:not(:disabled)') ?? [])];
    const i = all.indexOf(document.activeElement as HTMLButtonElement);
    all[(i + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus();
  }
  return (
    <div className={`popmenu ${className} ${open ? 'open' : ''}`} ref={ref}>
      <button
        type="button"
        className="icon-btn sm"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title={label}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOpen((o) => !o);
        }}
      >
        {icon}
      </button>
      {open && (
        <div className="popmenu-list" role="menu" aria-label={label} onKeyDown={onKey}>
          {items.map((it, i) =>
            it === 'sep' ? (
              <hr key={i} />
            ) : 'heading' in it ? (
              <div key={i} className="popmenu-heading">
                {it.heading}
              </div>
            ) : (
              <button
                key={i}
                type="button"
                role={it.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
                aria-checked={it.checked}
                disabled={it.disabled}
                className={it.danger ? 'danger' : ''}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setOpen(false);
                  it.onSelect();
                }}
              >
                <span className="popmenu-check" aria-hidden>
                  {it.checked ? '✓' : ''}
                </span>
                {it.label}
              </button>
            ),
          )}
        </div>
      )}
    </div>
  );
}

const DRAG_CHANNEL = 'application/x-huddle-channel';
const DRAG_SECTION = 'application/x-huddle-section';

/**
 * The sidebar's conversation sections: Starred, custom sections, Channels, Direct messages.
 * Drag conversations between sections (or use each row's ⋯ menu); drag section headers to reorder.
 */
export function SidebarSections({
  renderItem,
  onNewChannel,
  onNewDm,
  channelsFooter,
  dmsFooter,
}: {
  renderItem: (c: Channel) => ReactNode;
  onNewChannel?: () => void;
  onNewDm?: () => void;
  channelsFooter?: ReactNode;
  dmsFooter?: ReactNode;
}) {
  const { wid, channels, channelLabel, activeChannelId } = useWorkspace();
  const { sidebar, updateSidebar, setPrefs } = usePeople();
  const [dropKey, setDropKey] = useState<string | null>(null);
  const groups = buildSidebar(channels, sidebar, { label: channelLabel, keepId: activeChannelId });
  const custom = [...sidebar.sections].sort((a, b) => a.position - b.position);

  const fail = (e: unknown) => alert(errMsg(e));

  function setItem(channelId: string, patch: Partial<Omit<SidebarItemPref, 'channelId'>>) {
    const local = (s: SidebarState): SidebarState => {
      const cur = s.items.find((i) => i.channelId === channelId) ?? { channelId, sectionId: null, starred: false };
      return { ...s, items: [...s.items.filter((i) => i.channelId !== channelId), { ...cur, ...patch }] };
    };
    updateSidebar(local, () => api.setSidebarChannel(wid, channelId, patch)).catch(fail);
  }
  /** Place a channel in a section key: 'starred', a custom section id, or a default section. */
  function moveTo(channelId: string, key: string) {
    if (key === 'starred') setItem(channelId, { starred: true });
    else if (key === 'channels' || key === 'dms') setItem(channelId, { starred: false, sectionId: null });
    else setItem(channelId, { starred: false, sectionId: key });
  }
  async function newSection(channelId?: string) {
    const name = prompt('Name the new section', 'Projects')?.trim();
    if (!name) return;
    try {
      const { section } = await api.createSidebarSection(wid, name);
      await updateSidebar((s) => ({ ...s, sections: [...s.sections.filter((x) => x.id !== section.id), section] }), async () => {});
      if (channelId) moveTo(channelId, section.id);
    } catch (e) {
      fail(e);
    }
  }
  function renameSection(id: string, current: string) {
    const name = prompt('Rename section', current)?.trim();
    if (!name || name === current) return;
    updateSidebar((s) => ({ ...s, sections: s.sections.map((x) => (x.id === id ? { ...x, name } : x)) }), () => api.updateSidebarSection(wid, id, { name })).catch(fail);
  }
  function deleteSection(id: string, name: string) {
    if (!confirm(`Delete the "${name}" section? Its conversations move back to Channels and Direct messages.`)) return;
    updateSidebar(
      (s) => ({ ...s, sections: s.sections.filter((x) => x.id !== id), items: s.items.map((i) => (i.sectionId === id ? { ...i, sectionId: null } : i)) }),
      () => api.deleteSidebarSection(wid, id),
    ).catch(fail);
  }
  function reorder(ids: string[]) {
    updateSidebar((s) => ({ ...s, sections: s.sections.map((x) => ({ ...x, position: ids.indexOf(x.id) })) }), () => api.reorderSidebarSections(wid, ids)).catch(fail);
  }
  function moveSection(id: string, delta: number) {
    const ids = custom.map((s) => s.id);
    const i = ids.indexOf(id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    reorder(ids);
  }
  function toggleCollapsed(g: SidebarGroup) {
    if (g.kind === 'custom') {
      updateSidebar(
        (s) => ({ ...s, sections: s.sections.map((x) => (x.id === g.key ? { ...x, collapsed: !g.collapsed } : x)) }),
        () => api.updateSidebarSection(wid, g.key, { collapsed: !g.collapsed }),
      ).catch(fail);
    } else {
      const collapsed = g.collapsed ? sidebar.collapsed.filter((k) => k !== g.key) : [...sidebar.collapsed, g.key];
      setPrefs({ collapsed }).catch(fail);
    }
  }

  // ---- drag & drop
  function onDragOver(e: DragEvent, key: string) {
    const types = e.dataTransfer.types;
    if (!types.includes(DRAG_CHANNEL) && !(types.includes(DRAG_SECTION) && key !== 'starred' && key !== 'channels' && key !== 'dms')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setDropKey(key);
  }
  function onDrop(e: DragEvent, key: string) {
    e.preventDefault();
    setDropKey(null);
    const cid = e.dataTransfer.getData(DRAG_CHANNEL);
    const sid = e.dataTransfer.getData(DRAG_SECTION);
    if (cid) moveTo(cid, key);
    else if (sid && sid !== key) {
      const ids = custom.map((s) => s.id).filter((x) => x !== sid);
      ids.splice(ids.indexOf(key), 0, sid);
      reorder(ids);
    }
  }

  const prefItems: (MenuItem | 'sep' | { heading: string })[] = [
    { heading: 'Sort conversations' },
    { label: 'Alphabetically', checked: sidebar.sort === 'alpha', onSelect: () => setPrefs({ sort: 'alpha' }).catch(fail) },
    { label: 'By recent activity', checked: sidebar.sort === 'recent', onSelect: () => setPrefs({ sort: 'recent' }).catch(fail) },
    'sep',
    { label: 'Show unreads only', checked: sidebar.unreadsOnly, onSelect: () => setPrefs({ unreadsOnly: !sidebar.unreadsOnly }).catch(fail) },
    'sep',
    { label: 'Create a section…', onSelect: () => newSection() },
  ];

  return (
    <>
      <div className="side-prefs">
        <span className="side-prefs-label">{sidebar.sort === 'recent' ? 'Sorted by recent activity' : 'Sorted A–Z'}</span>
        {sidebar.unreadsOnly && (
          <button type="button" className="side-filter-pill" onClick={() => setPrefs({ unreadsOnly: false }).catch(fail)} title="Show all conversations">
            Unreads only ✕
          </button>
        )}
        <PopMenu label="Sidebar options" icon="⚙︎" items={prefItems} />
      </div>
      {groups.map((g) => {
        const isCustom = g.kind === 'custom';
        const idx = custom.findIndex((s) => s.id === g.key);
        const sectionMenu: (MenuItem | 'sep')[] = isCustom
          ? [
              { label: 'Rename section…', onSelect: () => renameSection(g.key, g.title) },
              { label: 'Move up', disabled: idx <= 0, onSelect: () => moveSection(g.key, -1) },
              { label: 'Move down', disabled: idx >= custom.length - 1, onSelect: () => moveSection(g.key, 1) },
              'sep',
              { label: 'Delete section', danger: true, onSelect: () => deleteSection(g.key, g.title) },
            ]
          : [];
        const empty = g.channels.length === 0;
        return (
          <div
            key={g.key}
            className={`side-group ${dropKey === g.key ? 'drop' : ''}`}
            onDragOver={(e) => onDragOver(e, g.key)}
            onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setDropKey(null)}
            onDrop={(e) => onDrop(e, g.key)}
          >
            <div
              className="side-section"
              draggable={isCustom}
              onDragStart={(e) => {
                if (!isCustom) return;
                e.dataTransfer.setData(DRAG_SECTION, g.key);
                e.dataTransfer.effectAllowed = 'move';
              }}
            >
              <button className="section-toggle" onClick={() => toggleCollapsed(g)} aria-expanded={!g.collapsed}>
                {g.collapsed ? '▸' : '▾'} {g.key === 'starred' ? '★ ' : ''}
                {g.title}
                {g.collapsed && g.unread > 0 && <span className="section-unread" aria-label={`${g.unread} unread`} />}
              </button>
              <span className="side-section-actions">
                {isCustom && <PopMenu label={`${g.title} section options`} items={sectionMenu} />}
                {g.key === 'channels' && onNewChannel && (
                  <button className="icon-btn sm" onClick={onNewChannel} title="Create a channel" aria-label="Create a channel">
                    ＋
                  </button>
                )}
                {g.key === 'dms' && onNewDm && (
                  <button className="icon-btn sm" onClick={onNewDm} title="New message" aria-label="New direct message">
                    ＋
                  </button>
                )}
              </span>
            </div>
            {!g.collapsed && (
              <ul className="side-list">
                {g.channels.map((c) => (
                  <ChannelRow key={c.id} c={c} groupKey={g.key} sections={custom} onMove={moveTo} onNewSection={newSection} onStar={(v) => setItem(c.id, { starred: v })}>
                    {renderItem(c)}
                  </ChannelRow>
                ))}
                {empty && isCustom && <li className="side-empty">Drag conversations here</li>}
                {empty && sidebar.unreadsOnly && !isCustom && <li className="side-empty">No unreads</li>}
                {g.key === 'channels' && !sidebar.unreadsOnly && channelsFooter}
                {g.key === 'dms' && !sidebar.unreadsOnly && dmsFooter}
              </ul>
            )}
          </div>
        );
      })}
    </>
  );
}

function ChannelRow({
  c,
  groupKey,
  sections,
  onMove,
  onNewSection,
  onStar,
  children,
}: {
  c: Channel;
  groupKey: string;
  sections: { id: string; name: string }[];
  onMove: (cid: string, key: string) => void;
  onNewSection: (cid: string) => void;
  onStar: (starred: boolean) => void;
  children: ReactNode;
}) {
  const starred = groupKey === 'starred';
  const isDm = c.kind === 'dm' || c.kind === 'group_dm';
  const items: (MenuItem | 'sep' | { heading: string })[] = [
    { label: starred ? 'Unstar' : 'Star', onSelect: () => onStar(!starred) },
    'sep',
    { heading: 'Move to' },
    ...sections.map((s) => ({ label: s.name, checked: groupKey === s.id, onSelect: () => onMove(c.id, s.id) })),
    { label: isDm ? 'Direct messages' : 'Channels', checked: groupKey === 'channels' || groupKey === 'dms', onSelect: () => onMove(c.id, isDm ? 'dms' : 'channels') },
    { label: 'New section…', onSelect: () => onNewSection(c.id) },
  ];
  return (
    <li
      className="side-row"
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData(DRAG_CHANNEL, c.id);
        e.dataTransfer.effectAllowed = 'move';
      }}
    >
      {children}
      <PopMenu className="side-row-menu" label="Conversation options" items={items} />
    </li>
  );
}
