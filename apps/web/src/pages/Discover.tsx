import { useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { canCreateOrRequestChannel, type ActivityItem, type Channel, type Message, type SearchResult } from '@huddle/shared';
import { api } from '../lib/api';
import { useWorkspace } from '../state/workspace';
import { MessageItem } from '../components/MessageItem';
import { Empty } from '../components/Empty';
import { NewChannelModal } from '../components/Dialogs';
import { relLabel } from '../lib/time';
import { useCommands } from '../state/commands';
import { ChannelGlyph } from '../components/shell/ChannelGlyph';
import { Icon, type IconName } from '../components/ui/Icon';
import { Tabs } from '../components/ui/Tabs';
import { LoadMore, usePaged } from '../lib/usePaged';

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

/** Shared list for search / saved / activity: message with a "#channel" context line, click to open. */
function ResultList({ items, onChange }: { items: { message: Message; context: string }[]; onChange: (m: Message) => void }) {
  const { wid } = useWorkspace();
  const nav = useNavigate();
  return (
    <div className="result-list">
      {items.map(({ message: m, context }) => (
        <div
          key={m.id}
          className="result"
          onClick={(e) => {
            if ((e.target as HTMLElement).closest('button,a')) return;
            nav(`/w/${wid}/c/${m.channelId}${m.parentId ? `?thread=${m.parentId}` : ''}`);
          }}
        >
          <MessageItem
            message={m}
            context={context}
            interactive
            onChange={onChange}
            onRemove={() => {}}
            onOpenThread={(x) => nav(`/w/${wid}/c/${x.channelId}?thread=${x.id}`)}
          />
        </div>
      ))}
    </div>
  );
}

function ctx(name: string, kind: string | undefined, m: Message) {
  const where = name.includes(',') || kind === 'dm' || /^[0-9a-f-]{36}/.test(name) ? 'Direct message' : `#${name}`;
  return `${where}${m.parentId ? ' · in a thread' : ''} · ${relLabel(m.createdAt)}`;
}

export function SavedPage() {
  const { wid, channels } = useWorkspace();
  // scale: cursor pages with infinite scroll
  const { items, setItems, hasMore, loadMore, loading } = usePaged<SearchResult>((cursor) => api.savedPage(wid, { cursor, limit: 30 }), [wid]);
  const kindOf = (id: string) => channels.find((c) => c.id === id)?.kind;
  return (
    <div className="pane page">
      <PageHead title="Later" icon="bookmark" />
      <LaterTabs current="saved" />
      <div className="page-body">
        {!items ? (
          <p className="muted">Loading…</p>
        ) : items.length === 0 ? (
          <Empty icon="bookmark" title="Nothing saved yet">
            Hover over a message and choose “Save for later” to keep it here, a simple list of things to come back to.
          </Empty>
        ) : (
          <ResultList
            items={items.map((r) => ({ message: r.message, context: ctx(r.channelName, kindOf(r.message.channelId), r.message) }))}
            onChange={(m) => setItems((l) => (m.saved ? l!.map((x) => (x.message.id === m.id ? { ...x, message: m } : x)) : l!.filter((x) => x.message.id !== m.id)))}
          />
        )}
        <LoadMore hasMore={hasMore} loading={loading} onMore={loadMore} />
      </div>
    </div>
  );
}

export function ActivityPage() {
  const { wid, channels } = useWorkspace();
  const { items, setItems, hasMore, loadMore, loading } = usePaged<ActivityItem>((cursor) => api.activityPage(wid, { cursor, limit: 30 }), [wid]); // scale
  const [filter, setFilter] = useState<'all' | 'mention' | 'thread_reply'>('all');
  const kindOf = (id: string) => channels.find((c) => c.id === id)?.kind;
  const shown = (items ?? []).filter((i) => filter === 'all' || i.kind === filter);
  return (
    <div className="pane page">
      <PageHead title="Activity" icon="bell" />
      <div className="page-sub">
        <Tabs<'all' | 'mention' | 'thread_reply'>
          label="Filter activity"
          value={filter}
          onChange={setFilter}
          items={[
            { id: 'all', label: 'All' },
            { id: 'mention', label: 'Mentions', icon: 'at', count: (items ?? []).filter((i) => i.kind === 'mention').length },
            { id: 'thread_reply', label: 'Threads', icon: 'threads', count: (items ?? []).filter((i) => i.kind === 'thread_reply').length },
          ]}
        />
      </div>
      <div className="page-body">
        {!items ? (
          <p className="muted">Loading…</p>
        ) : shown.length === 0 ? (
          <Empty icon="bell" title="You're all caught up">
            Mentions of you and replies to your threads show up here.
          </Empty>
        ) : (
          <ResultList
            items={shown.map((i) => ({
              message: i.message,
              context: `${i.kind === 'mention' ? 'Mentioned you' : 'Replied to your thread'} · ${ctx(i.channelName, kindOf(i.message.channelId), i.message)}`,
            }))}
            onChange={(m) => setItems((l) => l!.map((x) => (x.message.id === m.id ? { ...x, message: m } : x)))}
          />
        )}
        <LoadMore hasMore={hasMore} loading={loading} onMore={loadMore} />
      </div>
    </div>
  );
}

export function BrowsePage() {
  const { wid, me, workspace, upsertChannel } = useWorkspace();
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [creating, setCreating] = useState(false);
  // scale: pages from the server (search there too, so it covers channels not loaded yet)
  useEffect(() => {
    const id = window.setTimeout(() => setQuery(q.trim()), 250);
    return () => window.clearTimeout(id);
  }, [q]);
  const { items: list, setItems: setList, hasMore, loadMore, loading } = usePaged<Channel>((cursor) => api.browseChannelsPage(wid, { cursor, limit: 50, q: query || undefined }).then((r) => ({ items: r.channels, nextCursor: r.nextCursor })), [wid, query]);
  const shown = (list ?? []).filter((c) => showArchived || !c.isArchived);
  const canNew = canCreateOrRequestChannel(me.role, workspace.settings);
  return (
    <div className="pane page">
      <PageHead title="Channels" icon="hash">
        {canNew && (
          <button className="btn primary sm" onClick={() => setCreating(true)}>
            <Icon name="plus" size={14} /> Create channel
          </button>
        )}
      </PageHead>
      <div className="search-bar">
        <label className="input-with-icon grow">
          <Icon name="search" size={16} />
          <span className="sr-only">Filter channels</span>
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search for channels" />
        </label>
        <label className="check">
          <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> Show archived
        </label>
      </div>
      <div className="page-body flush">
        {!list ? (
          <p className="muted">Loading…</p>
        ) : shown.length === 0 ? (
          <Empty icon="hash" title="No channels found" action={canNew ? <button className="btn primary" onClick={() => setCreating(true)}>Create one</button> : undefined} />
        ) : (
          <ul className="browse-list">
            {shown.map((c) => (
              <li key={c.id} onClick={() => nav(`/w/${wid}/c/${c.id}`)}>
                <ChannelGlyph channel={c} size={20} />
                <div className="grow">
                  <b className="browse-name">{c.name}</b> {c.isArchived && <span className="tag">Archived</span>} {c.isDefault && <span className="tag">Default</span>}
                  <div className="muted small">
                    {c.isMember && (
                      <span className="joined">
                        <Icon name="check" size={12} strokeWidth={3} /> Joined ·{' '}
                      </span>
                    )}
                    {c.memberCount} {c.memberCount === 1 ? 'member' : 'members'}
                    {c.description && ` · ${c.description}`}
                  </div>
                </div>
                {!c.isMember && !c.isArchived && (
                  <button
                    className="btn sm"
                    onClick={async (e) => {
                      e.stopPropagation();
                      const r = await api.joinChannel(wid, c.id);
                      if (r.channel) upsertChannel(r.channel);
                      setList((l) => l && l.map((x) => (x.id === c.id ? { ...x, isMember: true, memberCount: (x.memberCount ?? 0) + 1 } : x)));
                    }}
                  >
                    Join
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        <LoadMore hasMore={hasMore} loading={loading} onMore={loadMore} label="More channels" />
      </div>
      {creating && <NewChannelModal onClose={() => setCreating(false)} />}
    </div>
  );
}
