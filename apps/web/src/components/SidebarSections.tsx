import { useState, type DragEvent, type ReactNode } from 'react';
import { buildSidebar, type Channel, type SidebarGroup, type SidebarItemPref, type SidebarState } from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { useWorkspace } from '../state/workspace';
import { usePeople } from '../state/people';
import { Icon } from './ui/Icon';
import { Menu, type MenuEntry } from './ui/Menu';
import { useToast } from './ui/Toast';
import { ConfirmDialog, Modal } from './Modal';
import { useMuteToggle } from './chan/SidebarMute';

const DRAG_CHANNEL = 'application/x-huddle-channel';
const DRAG_SECTION = 'application/x-huddle-section';

type Ask = { kind: 'new'; channelId?: string } | { kind: 'rename'; id: string; current: string } | { kind: 'delete'; id: string; name: string } | null;

/**
 * Sidebar layout actions (sections, stars, sort, unreads-only), synced to the account.
 * Used by the sidebar header's options menu and by the sections list.
 */
export function useSidebarActions() {
  const { wid, channels, channelLabel, activeChannelId } = useWorkspace();
  const { sidebar, updateSidebar, setPrefs } = usePeople();
  const toast = useToast();
  const [ask, setAsk] = useState<Ask>(null);
  const groups = buildSidebar(channels, sidebar, { label: channelLabel, keepId: activeChannelId });
  const custom = [...sidebar.sections].sort((a, b) => a.position - b.position);
  const fail = (e: unknown) => toast(errMsg(e), 'error');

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
  async function createSection(name: string, channelId?: string) {
    try {
      const { section } = await api.createSidebarSection(wid, name);
      await updateSidebar((s) => ({ ...s, sections: [...s.sections.filter((x) => x.id !== section.id), section] }), async () => {});
      if (channelId) moveTo(channelId, section.id);
    } catch (e) {
      fail(e);
    }
  }
  function renameSection(id: string, name: string) {
    updateSidebar((s) => ({ ...s, sections: s.sections.map((x) => (x.id === id ? { ...x, name } : x)) }), () => api.updateSidebarSection(wid, id, { name })).catch(fail);
  }
  function deleteSection(id: string) {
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

  const prefItems: MenuEntry[] = [
    { heading: 'Sort conversations' },
    { label: 'Alphabetically', checked: sidebar.sort === 'alpha', onSelect: () => setPrefs({ sort: 'alpha' }).catch(fail) },
    { label: 'By recent activity', checked: sidebar.sort === 'recent', onSelect: () => setPrefs({ sort: 'recent' }).catch(fail) },
    'sep',
    { label: 'Show unreads only', checked: sidebar.unreadsOnly, onSelect: () => setPrefs({ unreadsOnly: !sidebar.unreadsOnly }).catch(fail) },
    'sep',
    { label: 'Create a section…', icon: 'plus', onSelect: () => setAsk({ kind: 'new' }) },
  ];

  const dialogs = (
    <>
      {ask?.kind === 'new' && <SectionNameModal title="Create a section" initial="" confirm="Create" onClose={() => setAsk(null)} onSave={(n) => createSection(n, ask.channelId)} />}
      {ask?.kind === 'rename' && <SectionNameModal title="Rename section" initial={ask.current} confirm="Save" onClose={() => setAsk(null)} onSave={(n) => n !== ask.current && renameSection(ask.id, n)} />}
      {ask?.kind === 'delete' && (
        <ConfirmDialog title={`Delete “${ask.name}”?`} confirmLabel="Delete section" danger onConfirm={() => deleteSection(ask.id)} onClose={() => setAsk(null)}>
          Its conversations move back to Channels and Direct messages.
        </ConfirmDialog>
      )}
    </>
  );

  return { sidebar, setPrefs, groups, custom, setItem, moveTo, reorder, moveSection, toggleCollapsed, prefItems, setAsk, dialogs, fail };
}

export type SidebarActions = ReturnType<typeof useSidebarActions>;

function SectionNameModal({ title, initial, confirm, onClose, onSave }: { title: string; initial: string; confirm: string; onClose: () => void; onSave: (name: string) => void }) {
  const [name, setName] = useState(initial);
  return (
    <Modal title={title} onClose={onClose} size="sm">
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) return;
          onSave(name.trim());
          onClose();
        }}
      >
        <label>
          Name
          <input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="e.g. Projects" />
          <span className="hint">Sections are just for you. Drag conversations into them.</span>
        </label>
        <div className="form-actions">
          <button type="button" className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={!name.trim()}>
            {confirm}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * The sidebar's conversation sections: Starred, custom sections, Channels, Direct messages.
 * Drag conversations between sections (or use each row's menu); drag section headers to reorder.
 */
export function SidebarSections({
  actions: a,
  renderItem,
  titleFor,
  hide,
  onNewChannel,
  onNewDm,
  channelsFooter,
  dmsFooter,
}: {
  actions: SidebarActions;
  renderItem: (c: Channel) => ReactNode;
  /** v2: display names for the default sections ("Spaces", "People"). */
  titleFor?: (key: string, title: string) => string;
  /** Conversations shown elsewhere (bot DMs live under Apps). */
  hide?: (c: Channel, groupKey: string) => boolean;
  onNewChannel?: () => void;
  onNewDm?: () => void;
  channelsFooter?: ReactNode;
  dmsFooter?: ReactNode;
}) {
  const [dropKey, setDropKey] = useState<string | null>(null);
  const { sidebar, custom } = a;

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
    if (cid) a.moveTo(cid, key);
    else if (sid && sid !== key) {
      const ids = custom.map((s) => s.id).filter((x) => x !== sid);
      ids.splice(ids.indexOf(key), 0, sid);
      a.reorder(ids);
    }
  }

  return (
    <>
      {sidebar.unreadsOnly && (
        <button type="button" className="side-filter-pill" onClick={() => a.setPrefs({ unreadsOnly: false }).catch(a.fail)} title="Show all conversations">
          Showing unreads only
          <Icon name="close" size={12} />
        </button>
      )}
      {a.groups.map((g) => {
        const isCustom = g.kind === 'custom';
        const idx = custom.findIndex((s) => s.id === g.key);
        const sectionMenu: MenuEntry[] = isCustom
          ? [
              { label: 'Rename section…', icon: 'edit', onSelect: () => a.setAsk({ kind: 'rename', id: g.key, current: g.title }) },
              { label: 'Move up', icon: 'arrowUp', disabled: idx <= 0, onSelect: () => a.moveSection(g.key, -1) },
              { label: 'Move down', icon: 'arrowDown', disabled: idx >= custom.length - 1, onSelect: () => a.moveSection(g.key, 1) },
              'sep',
              { label: 'Delete section', icon: 'trash', danger: true, onSelect: () => a.setAsk({ kind: 'delete', id: g.key, name: g.title }) },
            ]
          : [];
        const shown = g.channels.filter((c) => !hide?.(c, g.key));
        const empty = shown.length === 0;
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
              <button type="button" className="section-toggle" onClick={() => a.toggleCollapsed(g)} aria-expanded={!g.collapsed}>
                <span className={`section-caret ${g.collapsed ? 'collapsed' : ''}`}>
                  <Icon name="caretDown" size={12} />
                </span>
                {g.key === 'starred' && <Icon name="starFill" size={13} />}
                <span className="section-name">{titleFor ? titleFor(g.key, g.title) : g.title}</span>
                {g.collapsed && g.unread > 0 && <span className="section-unread" aria-label={`${g.unread} unread`} />}
              </button>
              <span className="side-section-actions">
                {isCustom && (
                  <Menu label={`${g.title} section options`} className="side-mini" items={sectionMenu} align="end">
                    <Icon name="moreV" size={14} />
                  </Menu>
                )}
                {g.key === 'channels' && onNewChannel && (
                  <button type="button" className="side-mini" onClick={onNewChannel} aria-label="Create a channel" data-tooltip="Create a channel">
                    <Icon name="plus" size={14} />
                  </button>
                )}
                {g.key === 'dms' && onNewDm && (
                  <button type="button" className="side-mini" onClick={onNewDm} aria-label="New direct message" data-tooltip="New message">
                    <Icon name="plus" size={14} />
                  </button>
                )}
              </span>
            </div>
            {!g.collapsed && (
              <ul className="side-list">
                {shown.map((c) => (
                  <ChannelRow key={c.id} c={c} groupKey={g.key} sections={custom} onMove={a.moveTo} onNewSection={(cid) => a.setAsk({ kind: 'new', channelId: cid })} onStar={(v) => a.setItem(c.id, { starred: v })}>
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
  const mute = useMuteToggle(c); // chan: mute / unmute from the sidebar
  const items: MenuEntry[] = [
    { label: starred ? 'Unstar' : 'Star', icon: starred ? 'starFill' : 'star', onSelect: () => onStar(!starred) },
    mute,
    'sep',
    { heading: 'Move to' },
    ...sections.map((s) => ({ label: s.name, checked: groupKey === s.id, onSelect: () => onMove(c.id, s.id) })),
    { label: isDm ? 'Direct messages' : 'Channels', checked: groupKey === 'channels' || groupKey === 'dms', onSelect: () => onMove(c.id, isDm ? 'dms' : 'channels') },
    { label: 'New section…', icon: 'plus', onSelect: () => onNewSection(c.id) },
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
      <Menu label="Conversation options" className="side-mini side-row-menu" items={items} align="end" tooltip={false}>
        <Icon name="moreV" size={14} />
      </Menu>
    </li>
  );
}
