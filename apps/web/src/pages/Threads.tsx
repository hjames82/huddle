import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { canPostInChannel, mergeMessage, type Message, type ThreadSummary } from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { useOnReconnect } from '../lib/useReconnect';
import { useWorkspace } from '../state/workspace';
import { useSocketEvent } from '../state/socket';
import { useThreads } from '../state/threads';
import { MessageItem } from '../components/MessageItem';
import { Composer } from '../components/Composer';
import { Empty } from '../components/Empty';
import { MessageMenuProvider } from '../components/MessageMenu';

type Patch = (id: string, fn: (t: ThreadSummary) => ThreadSummary | null) => void;

/** Threads you follow — unread replies first — with inline replies. */
export function ThreadsPage() {
  const { wid, workspace } = useWorkspace();
  const { setUnreadThreads } = useThreads();
  const nav = useNavigate();
  const [threads, setThreads] = useState<ThreadSummary[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  /** Read position per thread when it first showed up here, so new replies stay highlighted after they're read. */
  const since = useRef(new Map<string, string | null>());
  const listRef = useRef<ThreadSummary[] | null>(null);
  listRef.current = threads;

  const remember = (list: ThreadSummary[]) => {
    for (const t of list) if (!since.current.has(t.threadId)) since.current.set(t.threadId, t.unreadCount > 0 ? t.lastReadAt : null);
  };
  const load = useCallback(async () => {
    const r = await api.listThreads(wid);
    remember(r.threads);
    setThreads(r.threads);
    setHasMore(r.hasMore);
    setUnreadThreads(r.unreadThreads);
  }, [wid, setUnreadThreads]);

  useEffect(() => {
    setThreads(null);
    since.current = new Map();
    load().catch((e) => setErr(errMsg(e)));
  }, [load]);
  useOnReconnect(() => load().catch(() => {}));

  const patch: Patch = useCallback((id, fn) => {
    setThreads((l) => (l ? l.map((t) => (t.threadId === id ? fn(t) : t)).filter((t): t is ThreadSummary => !!t) : l));
  }, []);
  const patchMessage = (m: Pick<Message, 'id'>, fn: (x: Message) => Message) =>
    setThreads((l) =>
      l
        ? l.map((t) => (t.root.id === m.id ? { ...t, root: fn(t.root) } : t.replies.some((r) => r.id === m.id) ? { ...t, replies: t.replies.map((r) => (r.id === m.id ? fn(r) : r)) } : t))
        : l,
    );

  useSocketEvent('message.created', ({ message }) => {
    if (message.workspaceId !== wid || !message.parentId) return;
    patch(message.parentId, (t) => (t.replies.some((r) => r.id === message.id) ? t : { ...t, replies: [...t.replies, message] }));
  });
  useSocketEvent('message.updated', ({ message }) => message.workspaceId === wid && patchMessage(message, (x) => mergeMessage(x, message)));
  useSocketEvent('reaction.updated', (p) => p.workspaceId === wid && patchMessage({ id: p.messageId }, (x) => ({ ...x, reactions: p.reactions })));
  useSocketEvent('message.refs', (p) => p.workspaceId === wid && patchMessage({ id: p.messageId }, (x) => ({ ...x, shared: p.shared, unfurls: p.unfurls })));
  useSocketEvent('message.deleted', (p) => {
    if (p.workspaceId !== wid) return;
    if (!p.parentId) patch(p.messageId, () => null);
    else patch(p.parentId, (t) => ({ ...t, replies: t.replies.filter((r) => r.id !== p.messageId) }));
  });
  useSocketEvent('thread.updated', (p) => {
    if (p.workspaceId !== wid) return;
    const known = listRef.current?.some((t) => t.threadId === p.threadId);
    if (known) patch(p.threadId, (t) => ({ ...t, following: p.following, unreadCount: p.unreadCount, lastReadAt: p.lastReadAt }));
    else if (p.following && p.unreadCount > 0) load().catch(() => {}); // a thread you just started following
  });

  async function markAll() {
    try {
      await api.markAllThreadsRead(wid);
      setThreads((l) => (l ? l.map((t) => ({ ...t, unreadCount: 0 })) : l));
      setUnreadThreads(0);
    } catch (e) {
      setErr(errMsg(e));
    }
  }
  async function more() {
    const last = threads?.filter((t) => t.unreadCount === 0).at(-1);
    if (!last?.root.lastReplyAt) return;
    const r = await api.listThreads(wid, { before: last.root.lastReplyAt });
    remember(r.threads);
    setThreads((l) => [...(l ?? []), ...r.threads.filter((t) => !l?.some((x) => x.threadId === t.threadId))]);
    setHasMore(r.hasMore);
  }

  const unread = threads?.filter((t) => t.unreadCount > 0).length ?? 0;
  return (
    <div className="pane page">
      <header className="page-head">
        <button className="icon-btn mobile-only" onClick={() => nav(`/w/${wid}`)} aria-label="Back">
          ←
        </button>
        <h1>Threads</h1>
        <div className="grow" />
        {unread > 0 && (
          <button className="btn ghost sm" onClick={markAll}>
            Mark all read
          </button>
        )}
      </header>
      {err && <div className="error-box">{err}</div>}
      <div className="page-body">
        {!workspace.settings.features.threads ? (
          <Empty icon="threads" title="Threads are turned off">
            An admin turned off threads in this workspace.
          </Empty>
        ) : threads === null ? (
          <p className="muted">Loading…</p>
        ) : threads.length === 0 ? (
          <Empty icon="threads" title="No threads yet">
            Threads you start, reply to, or are mentioned in show up here. You can also follow any thread from its panel.
          </Empty>
        ) : (
          <div className="thread-cards">
            {threads.map((t) => (
              <ThreadCard key={t.threadId} t={t} since={since.current.get(t.threadId) ?? null} patch={patch} />
            ))}
            {hasMore && (
              <button className="btn ghost" onClick={() => more().catch((e) => setErr(errMsg(e)))}>
                Show older threads
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function ThreadCard({ t, since, patch }: { t: ThreadSummary; since: string | null; patch: Patch }) {
  const { wid, me, channels, channelLabel } = useWorkspace();
  const { setUnreadThreads } = useThreads();
  const nav = useNavigate();
  const card = useRef<HTMLElement>(null);
  const hold = useRef(false);
  const [mark, setMark] = useState<string | null>(since);
  const channel = channels.find((c) => c.id === t.channelId);
  const interactive = !!channel?.isMember && !channel.isArchived;
  const place = t.channelKind === 'public' || t.channelKind === 'private' ? `#${t.channelName}` : channel ? channelLabel(channel) : 'Direct message';
  const hidden = t.root.replyCount - t.replies.length;
  const openUrl = `/w/${wid}/c/${t.channelId}?thread=${t.threadId}`;

  // Reading: once the card has been on screen for a moment, its new replies count as read.
  useEffect(() => {
    const el = card.current;
    if (!el || t.unreadCount === 0 || hold.current) return;
    let timer: number | undefined;
    const io = new IntersectionObserver(
      ([e]) => {
        window.clearTimeout(timer);
        if (e.isIntersecting && !document.hidden)
          timer = window.setTimeout(() => {
            api
              .markThreadRead(wid, t.threadId)
              .then((r) => patch(t.threadId, (x) => ({ ...x, ...r.state })))
              .catch(() => {});
          }, 1500);
      },
      { threshold: 0.6 },
    );
    io.observe(el);
    return () => {
      io.disconnect();
      window.clearTimeout(timer);
    };
  }, [wid, t.threadId, t.unreadCount, patch]);

  async function expand() {
    const r = await api.getThread(wid, t.threadId);
    patch(t.threadId, (x) => ({ ...x, root: r.parent, replies: r.replies }));
  }
  async function toggleFollow() {
    const r = await api.setFollowing(wid, t.threadId, !t.following);
    patch(t.threadId, (x) => ({ ...x, ...r.state }));
    api.unreadThreads(wid).then((u) => setUnreadThreads(u.unreadThreads)).catch(() => {});
  }
  const update = (m: Message) =>
    patch(t.threadId, (x) => (m.id === x.root.id ? { ...x, root: m } : { ...x, replies: x.replies.map((r) => (r.id === m.id ? m : r)) }));
  const remove = (id: string) =>
    patch(t.threadId, (x) => (id === x.root.id ? null : { ...x, replies: x.replies.filter((r) => r.id !== id) }));
  const isNew = (m: Message) => !!mark && m.createdAt > mark && m.userId !== me.userId;

  return (
    <article ref={card} className={`thread-card ${t.unreadCount > 0 ? 'unread' : ''}`} aria-label={`Thread in ${place}`}>
      <header className="thread-card-head">
        <Link to={`/w/${wid}/c/${t.channelId}`} className="thread-card-place">
          {place}
        </Link>
        {t.unreadCount > 0 && <span className="badge soft">{t.unreadCount} new</span>}
        <span className="grow" />
        <button className={`btn sm follow-btn ${t.following ? 'on' : ''}`} aria-pressed={t.following} onClick={() => toggleFollow().catch(() => {})}>
          {t.following ? 'Following' : 'Follow'}
        </button>
        <Link className="btn ghost sm" to={openUrl}>
          Open
        </Link>
      </header>
      <MessageMenuProvider
        value={{
          scope: 'thread',
          onMarkUnread: (_m, lastReadAt) => {
            hold.current = true;
            setMark(lastReadAt);
            api.getThreadState(wid, t.threadId).then((r) => patch(t.threadId, (x) => ({ ...x, ...r.state }))).catch(() => {});
          },
        }}
      >
        <MessageItem message={t.root} interactive={interactive} inThread onChange={update} onRemove={remove} />
        {hidden > 0 && (
          <button className="thread-more" onClick={() => expand().catch(() => {})}>
            Show {hidden} more {hidden === 1 ? 'reply' : 'replies'}
          </button>
        )}
        <div className="thread-card-replies">
          {t.replies.map((r) => (
            <div key={r.id} className={isNew(r) ? 'is-new' : undefined}>
              <MessageItem message={r} interactive={interactive} inThread onChange={update} onRemove={remove} />
            </div>
          ))}
        </div>
      </MessageMenuProvider>
      {channel && interactive && canPostInChannel(me.role, channel) ? (
        <Composer
          channelId={t.channelId}
          parentId={t.threadId}
          placeholder="Reply…"
          onSend={async (body, attachmentIds) => {
            const r = await api.postReply(wid, t.channelId, { body, parentId: t.threadId, attachmentIds });
            hold.current = false;
            patch(t.threadId, (x) => ({
              ...x,
              following: true,
              unreadCount: 0,
              replies: x.replies.some((m) => m.id === r.message.id) ? x.replies : [...x.replies, r.message],
            }));
          }}
        />
      ) : null}
    </article>
  );
}
