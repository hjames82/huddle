import { useEffect, useState, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { canCreateChannel, type ActivityItem, type Channel, type Message, type SearchResult } from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { useWorkspace } from '../state/workspace';
import { MessageItem } from '../components/MessageItem';
import { Empty } from '../components/Empty';
import { Avatar } from '../components/Avatar';
import { NewChannelModal, NewDmModal } from '../components/Dialogs';
import { relLabel } from '../lib/time';

function PageHead({ title, children }: { title: string; children?: ReactNode }) {
  const nav = useNavigate();
  const { wid } = useWorkspace();
  return (
    <header className="page-head">
      <button className="icon-btn mobile-only" onClick={() => nav(`/w/${wid}`)} aria-label="Back">
        ←
      </button>
      <h1>{title}</h1>
      <div className="grow" />
      {children}
    </header>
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

export function SearchPage() {
  const { wid, channels } = useWorkspace();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get('q') ?? '');
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const kindOf = (id: string) => channels.find((c) => c.id === id)?.kind;

  useEffect(() => {
    const term = params.get('q');
    if (!term) {
      setResults(null);
      return;
    }
    setQ(term);
    setErr(null);
    api
      .search(wid, term)
      .then((r) => setResults(r.results))
      .catch((e) => setErr(errMsg(e)));
  }, [params, wid]);

  return (
    <div className="pane page">
      <PageHead title="Search" />
      <form
        className="search-bar"
        onSubmit={(e) => {
          e.preventDefault();
          if (q.trim()) setParams({ q: q.trim() });
        }}
      >
        <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search messages in channels you can see" />
        <button className="btn primary">Search</button>
      </form>
      {err && <div className="error-box">{err}</div>}
      <div className="page-body">
        {results === null ? (
          <Empty icon="🔍" title="Find anything">
            Search for words, phrases (in "quotes"), or exclude words with a minus, like <code>launch -draft</code>.
          </Empty>
        ) : results.length === 0 ? (
          <Empty icon="🤷" title="No results">
            Try fewer or different words.
          </Empty>
        ) : (
          <>
            <p className="muted small">{results.length} results</p>
            <ResultList
              items={results.map((r) => ({ message: r.message, context: ctx(r.channelName, kindOf(r.message.channelId), r.message) }))}
              onChange={(m) => setResults((l) => l!.map((x) => (x.message.id === m.id ? { ...x, message: m } : x)))}
            />
          </>
        )}
      </div>
    </div>
  );
}

export function SavedPage() {
  const { wid, channels } = useWorkspace();
  const [items, setItems] = useState<SearchResult[] | null>(null);
  useEffect(() => {
    api.listSaved(wid).then((r) => setItems(r.items));
  }, [wid]);
  const kindOf = (id: string) => channels.find((c) => c.id === id)?.kind;
  return (
    <div className="pane page">
      <PageHead title="Saved for later" />
      <div className="page-body">
        {!items ? (
          <p className="muted">Loading…</p>
        ) : items.length === 0 ? (
          <Empty icon="★" title="Nothing saved yet">
            Hover over any message and click ☆ to save it here — a simple to-do list for things to come back to.
          </Empty>
        ) : (
          <ResultList
            items={items.map((r) => ({ message: r.message, context: ctx(r.channelName, kindOf(r.message.channelId), r.message) }))}
            onChange={(m) => setItems((l) => (m.saved ? l!.map((x) => (x.message.id === m.id ? { ...x, message: m } : x)) : l!.filter((x) => x.message.id !== m.id)))}
          />
        )}
      </div>
    </div>
  );
}

export function ActivityPage() {
  const { wid, channels } = useWorkspace();
  const [items, setItems] = useState<ActivityItem[] | null>(null);
  const [filter, setFilter] = useState<'all' | 'mention' | 'thread_reply'>('all');
  useEffect(() => {
    api.activity(wid).then((r) => setItems(r.items));
  }, [wid]);
  const kindOf = (id: string) => channels.find((c) => c.id === id)?.kind;
  const shown = (items ?? []).filter((i) => filter === 'all' || i.kind === filter);
  return (
    <div className="pane page">
      <PageHead title="Activity">
        <div className="segmented">
          {(
            [
              ['all', 'All'],
              ['mention', '@ Mentions'],
              ['thread_reply', 'Threads'],
            ] as const
          ).map(([v, l]) => (
            <button key={v} className={filter === v ? 'on' : ''} onClick={() => setFilter(v)}>
              {l}
            </button>
          ))}
        </div>
      </PageHead>
      <div className="page-body">
        {!items ? (
          <p className="muted">Loading…</p>
        ) : shown.length === 0 ? (
          <Empty icon="🔔" title="You're all caught up">
            Mentions of you and replies to your threads show up here.
          </Empty>
        ) : (
          <ResultList
            items={shown.map((i) => ({
              message: i.message,
              context: `${i.kind === 'mention' ? '@ Mentioned you' : '💬 Replied to a thread'} · ${ctx(i.channelName, kindOf(i.message.channelId), i.message)}`,
            }))}
            onChange={(m) => setItems((l) => l!.map((x) => (x.message.id === m.id ? { ...x, message: m } : x)))}
          />
        )}
      </div>
    </div>
  );
}

export function BrowsePage() {
  const { wid, me, workspace, upsertChannel } = useWorkspace();
  const nav = useNavigate();
  const [list, setList] = useState<Channel[] | null>(null);
  const [q, setQ] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [creating, setCreating] = useState(false);
  useEffect(() => {
    api.browseChannels(wid).then((r) => setList(r.channels));
  }, [wid]);
  const shown = (list ?? []).filter((c) => (showArchived || !c.isArchived) && (c.name.includes(q.toLowerCase()) || c.description.toLowerCase().includes(q.toLowerCase())));
  const canNew = canCreateChannel(me.role, 'public', workspace.settings) || canCreateChannel(me.role, 'private', workspace.settings);
  return (
    <div className="pane page">
      <PageHead title="Browse channels">
        {canNew && (
          <button className="btn primary sm" onClick={() => setCreating(true)}>
            ＋ New channel
          </button>
        )}
      </PageHead>
      <div className="search-bar">
        <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter by name or description" />
        <label className="check">
          <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> Show archived
        </label>
      </div>
      <div className="page-body">
        {!list ? (
          <p className="muted">Loading…</p>
        ) : shown.length === 0 ? (
          <Empty icon="#" title="No channels found" action={canNew ? <button className="btn primary" onClick={() => setCreating(true)}>Create one</button> : undefined} />
        ) : (
          <ul className="browse-list">
            {shown.map((c) => (
              <li key={c.id} onClick={() => nav(`/w/${wid}/c/${c.id}`)}>
                <div className="grow">
                  <b># {c.name}</b> {c.isArchived && <span className="tag">archived</span>} {c.isDefault && <span className="tag">default</span>}
                  <div className="muted small">
                    {c.isMember && <span className="joined">✓ Joined · </span>}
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
                      setList((l) => l!.map((x) => (x.id === c.id ? { ...x, isMember: true, memberCount: (x.memberCount ?? 0) + 1 } : x)));
                    }}
                  >
                    Join
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
      {creating && <NewChannelModal onClose={() => setCreating(false)} />}
    </div>
  );
}

export function PeoplePage() {
  const { wid, members, online, me } = useWorkspace();
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const [dm, setDm] = useState(false);
  const shown = members.filter(
    (m) => !m.deactivated && (m.displayName.toLowerCase().includes(q.toLowerCase()) || m.email.includes(q.toLowerCase()) || m.title.toLowerCase().includes(q.toLowerCase())),
  );
  const sorted = [...shown].sort((a, b) => Number(online.has(b.userId)) - Number(online.has(a.userId)) || a.displayName.localeCompare(b.displayName));
  return (
    <div className="pane page">
      <PageHead title="People" />
      <div className="search-bar">
        <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name, title or email" />
      </div>
      <div className="page-body">
        <ul className="people-grid">
          {sorted.map((m) => (
            <li key={m.userId} className="person">
              <Avatar name={m.displayName} url={m.avatarUrl} id={m.userId} size={48} online={online.has(m.userId)} />
              <div className="grow">
                <b>{m.displayName}</b> {m.role !== 'member' && <span className="tag">{m.role}</span>}
                <div className="muted small">{m.title || m.email}</div>
                {(m.statusEmoji || m.statusText) && (
                  <div className="small">
                    {m.statusEmoji} {m.statusText}
                  </div>
                )}
              </div>
              <button
                className="btn sm"
                onClick={async () => {
                  try {
                    const r = await api.openDm(wid, [m.userId]);
                    nav(`/w/${wid}/c/${r.channel.id}`);
                  } catch (e) {
                    alert(errMsg(e));
                  }
                }}
              >
                {m.userId === me.userId ? 'Notes' : 'Message'}
              </button>
            </li>
          ))}
        </ul>
        {sorted.length === 0 && <Empty icon="👤" title="No one matches that search" />}
      </div>
      {dm && <NewDmModal onClose={() => setDm(false)} />}
    </div>
  );
}
