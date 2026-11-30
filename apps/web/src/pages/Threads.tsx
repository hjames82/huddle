import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { mergeMessage, type Message, type ThreadSummary } from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { useOnReconnect } from '../lib/useReconnect';
import { useWorkspace } from '../state/workspace';
import { useSocketEvent } from '../state/socket';
import { useThreads } from '../state/threads';
import { Avatar } from '../components/Avatar';
import { Body } from '../components/Body';
import { Empty } from '../components/Empty';
import { Icon } from '../components/ui/Icon';
import { ChannelGlyph } from '../components/shell/ChannelGlyph';
import { SplitView, useConversationPath } from '../components/shell/SplitView';
import { listTime } from '../lib/time';
import { PageHead } from './PageHead';

type Patch = (id: string, fn: (t: ThreadSummary) => ThreadSummary | null) => void;

/** Threads you follow — unread replies first. Each opens beside the list, in its conversation. */
export function ThreadsPage() {
  const { wid, workspace } = useWorkspace();
  const { setUnreadThreads } = useThreads();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const convoPath = useConversationPath();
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
  const openThread = (t: ThreadSummary) => nav(convoPath(`c/${t.channelId}?thread=${t.threadId}`));
  return (
    <SplitView page="threads" label="Threads" emptyIcon="threads" emptyTitle="Threads" emptyText="Pick a thread to read and reply to it beside its conversation.">
    <div className="pane page">
      <PageHead title="Threads" icon="threads">
        {unread > 0 && (
          <button className="btn sm" onClick={markAll}>
            <Icon name="check" size={14} /> Mark all read
          </button>
        )}
      </PageHead>
      {err && <div className="error-box inset">{err}</div>}
      <div className="page-body flush">
        {!workspace.settings.features.threads ? (
          <Empty icon="threads" title="Threads are turned off">
            An admin turned off threads in this workspace.
          </Empty>
        ) : threads === null ? (
          <p className="muted inset">Loading…</p>
        ) : threads.length === 0 ? (
          <Empty icon="threads" title="No threads yet">
            Threads you start, reply to, or are mentioned in show up here. You can also follow any thread from its panel.
          </Empty>
        ) : (
          <ul className="list-rows" aria-label="Threads">
            {threads.map((t) => (
              <ThreadRow key={t.threadId} t={t} active={params.get('thread') === t.threadId} onOpen={() => openThread(t)} />
            ))}
            {hasMore && (
              <li>
                <button className="btn ghost block" onClick={() => more().catch((e) => setErr(errMsg(e)))}>
                  Show older threads
                </button>
              </li>
            )}
          </ul>
        )}
      </div>
    </div>
    </SplitView>
  );
}

/** One thread in the list pane: where, who started it, the latest reply, and what's new. Opens beside the list. */
function ThreadRow({ t, active, onOpen }: { t: ThreadSummary; active: boolean; onOpen: () => void }) {
  const { channels, channelLabel, memberMap } = useWorkspace();
  const channel = channels.find((c) => c.id === t.channelId);
  const place = t.channelKind === 'public' || t.channelKind === 'private' ? t.channelName : channel ? channelLabel(channel) : 'Direct message';
  const last = t.replies.at(-1) ?? t.root;
  const author = memberMap.get(last.userId);
  const rootAuthor = memberMap.get(t.root.userId);
  const people = (t.root.replyUserIds?.length ? t.root.replyUserIds : [t.root.userId]).slice(0, 3);
  return (
    <li>
      <button type="button" className={`list-row thread-row ${t.unreadCount > 0 ? 'unread' : ''} ${active ? 'open' : ''}`} aria-current={active ? 'true' : undefined} onClick={onOpen}>
        <span className="list-row-lead">
          {channel ? (
            <ChannelGlyph channel={channel} size={36} tile presence />
          ) : (
            <span className="today-tile">
              <Icon name="threads" size={18} />
            </span>
          )}
        </span>
        <span className="list-row-main">
          <span className="list-row-line">
            <b className="list-row-title">{place}</b>
            {t.unreadCount > 0 && <span className="chip hot">{t.unreadCount} new</span>}
            <span className="grow" />
            {t.root.lastReplyAt && <time className="list-row-time">{listTime(t.root.lastReplyAt)}</time>}
          </span>
          <span className="list-row-text strong">
            {rootAuthor?.displayName.split(/\s+/)[0] ?? 'Someone'}: <Body body={t.root.body || '(attachment)'} inert />
          </span>
          {last !== t.root && (
            <span className="list-row-text">
              {author?.displayName.split(/\s+/)[0] ?? 'Someone'}: <Body body={last.body || '(attachment)'} inert />
            </span>
          )}
          <span className="list-row-foot">
            <span className="avatar-stack" aria-hidden>
              {people.map((id) => (
                <Avatar key={id} name={memberMap.get(id)?.displayName ?? '?'} url={memberMap.get(id)?.avatarUrl} id={id} size={18} />
              ))}
            </span>
            <span className="accent-link">
              {t.root.replyCount} {t.root.replyCount === 1 ? 'reply' : 'replies'}
            </span>
            {!t.following && <span className="muted">· not following</span>}
          </span>
        </span>
      </button>
    </li>
  );
}
