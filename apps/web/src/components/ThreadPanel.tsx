import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { canAlsoSendToChannel, canPostInChannel, firstUnreadId, mergeMessage, type Channel, type Message, type ThreadState } from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { useOnReconnect } from '../lib/useReconnect';
import { useWorkspace } from '../state/workspace';
import { useSocketEvent } from '../state/socket';
import { MessageItem } from './MessageItem';
import { MessageList } from './MessageList';
import { sendQueued, useOutbox } from '../state/outbox';
import { settlePending } from '@huddle/shared';
import { Composer } from './Composer';
import { TypingLine } from './TypingLine';
import { MessageMenuProvider } from './MessageMenu';
import { EphemeralNotes } from './CommandBits';
import { IconButton } from './ui/Button';
import { SummarizeButton } from './AiSummary';

const W_KEY = 'huddle.threadWidth';
const MIN_W = 340;
const MAX_W = 640;
const clampW = (w: number) => Math.max(MIN_W, Math.min(MAX_W, Math.round(w)));
function readWidth() {
  try {
    const v = Number(localStorage.getItem(W_KEY));
    return v ? clampW(v) : 400;
  } catch {
    return 400;
  }
}

export function ThreadPanel({ channel, rootId, focusId, onClose }: { channel: Channel; rootId: string; focusId?: string | null; onClose: () => void }) {
  const { wid, me, channelLabel } = useWorkspace();
  const [parent, setParent] = useState<Message | null>(null);
  const [replies, setReplies] = useState<Message[]>([]);
  const outgoing = useOutbox(wid, channel.id, rootId, replies); // polish: optimistic replies
  const timeline = useMemo(() => (outgoing.length ? [...replies, ...outgoing] : replies), [replies, outgoing]);
  const [error, setError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [state, setState] = useState<ThreadState | null>(null);
  /** Where you'd read up to when you opened the thread (for the "New" line). */
  const [since, setSince] = useState<string | null>(null);
  const [alsoSend, setAlsoSend] = useState(false);
  const holdRead = useRef(false);
  const [width, setWidth] = useState(readWidth);
  useEffect(() => {
    try {
      localStorage.setItem(W_KEY, String(width));
    } catch {
      /* private mode */
    }
  }, [width]);
  /** Drag the panel's left edge to resize it. */
  function startResize(e: React.PointerEvent) {
    e.preventDefault();
    const x0 = e.clientX;
    const w0 = width;
    const move = (ev: PointerEvent) => setWidth(clampW(w0 + (x0 - ev.clientX)));
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.classList.remove('resizing');
    };
    document.body.classList.add('resizing');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }
  const readTimer = useRef<number | undefined>(undefined);

  const markRead = useCallback(() => {
    if (holdRead.current) return;
    api
      .markThreadRead(wid, rootId)
      .then((r) => setState(r.state))
      .catch(() => {});
  }, [wid, rootId]);

  const load = useCallback(
    (initial: boolean) =>
      Promise.all([api.getThread(wid, rootId), api.getThreadState(wid, rootId)])
        .then(([r, s]) => {
          setParent(r.parent);
          setReplies(r.replies);
          setState(s.state);
          if (initial && s.state.unreadCount > 0) setSince(s.state.lastReadAt);
          markRead();
        })
        .catch((e) => setError(errMsg(e))),
    [wid, rootId, markRead],
  );

  useEffect(() => {
    setParent(null);
    setReplies([]);
    setError(null);
    setState(null);
    setSince(null);
    setAlsoSend(false);
    holdRead.current = false;
    load(true);
  }, [load]);

  // Replies sent while we were offline.
  useOnReconnect(() => load(false));

  useSocketEvent('message.created', ({ message }) => {
    if (message.parentId !== rootId) return;
    setReplies((l) => (l.some((x) => x.id === message.id) ? l : [...l, message]));
    if (message.userId !== me.userId && !document.hidden) {
      window.clearTimeout(readTimer.current);
      readTimer.current = window.setTimeout(markRead, 800);
    }
  });
  useSocketEvent('message.updated', ({ message }) => {
    if (message.id === rootId) setParent((p) => (p ? mergeMessage(p, message) : p));
    else if (message.parentId === rootId) setReplies((l) => l.map((x) => (x.id === message.id ? mergeMessage(x, message) : x)));
  });
  useSocketEvent('message.deleted', ({ messageId }) => {
    if (messageId === rootId) onClose();
    else setReplies((l) => l.filter((x) => x.id !== messageId));
  });
  useSocketEvent('reaction.updated', ({ messageId, reactions }) => {
    if (messageId === rootId) setParent((p) => (p ? { ...p, reactions } : p));
    else setReplies((l) => l.map((x) => (x.id === messageId ? { ...x, reactions } : x)));
  });
  useSocketEvent('message.refs', ({ workspaceId, messageId, shared, unfurls }) => {
    if (workspaceId !== wid) return;
    if (messageId === rootId) setParent((p) => (p ? { ...p, shared, unfurls } : p));
    else setReplies((l) => l.map((x) => (x.id === messageId ? { ...x, shared, unfurls } : x)));
  });
  useSocketEvent('thread.updated', (p) => {
    if (p.workspaceId === wid && p.threadId === rootId) setState({ threadId: p.threadId, following: p.following, lastReadAt: p.lastReadAt, unreadCount: p.unreadCount });
  });

  const interactive = !!channel.isMember && !channel.isArchived;
  const canPost = canPostInChannel(me.role, channel);
  const canAlsoSend = canAlsoSendToChannel(me.role, channel);
  const isRoom = channel.kind === 'public' || channel.kind === 'private';
  const update = (m: Message) => {
    if (m.id === rootId) setParent(m);
    else setReplies((l) => l.map((x) => (x.id === m.id ? m : x)));
  };

  async function toggleFollow() {
    try {
      const r = await api.setFollowing(wid, rootId, !state?.following);
      setState(r.state);
    } catch (e) {
      setError(errMsg(e));
    }
  }

  const alsoSendBox =
    canPost && canAlsoSend ? (
      <label className="also-send">
        <input type="checkbox" checked={alsoSend} onChange={(e) => setAlsoSend(e.target.checked)} />
        <span>Also send to {isRoom ? `# ${channel.name}` : 'the conversation'}</span>
      </label>
    ) : null;

  return (
    <aside className="thread-panel" aria-label="Thread" style={{ width }}>
      <div
        className="thread-resize"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize thread panel"
        aria-valuemin={MIN_W}
        aria-valuemax={MAX_W}
        aria-valuenow={width}
        tabIndex={0}
        onPointerDown={startResize}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') setWidth((w) => clampW(w + 20));
          if (e.key === 'ArrowRight') setWidth((w) => clampW(w - 20));
        }}
      />
      <div className="panel-head">
        <div className="panel-title">
          <h2>Thread</h2>
          <span className="panel-sub">{isRoom ? `# ${channel.name}` : channelLabel(channel)}</span>
        </div>
        <div className="panel-actions">
          {state && interactive && (
            <button
              type="button"
              className={`btn sm follow-btn ${state.following ? 'on' : ''}`}
              onClick={toggleFollow}
              aria-pressed={state.following}
              data-tooltip={state.following ? 'Stop getting updates about this thread' : 'Get updates about new replies'}
            >
              {state.following ? 'Following' : 'Follow'}
            </button>
          )}
          <SummarizeButton compact scope={{ scope: 'thread', threadId: rootId }} title="Thread summary" subtitle={isRoom ? `In #${channel.name}` : channelLabel(channel)} />
          <IconButton icon="close" label="Close thread" onClick={onClose} />
        </div>
      </div>
      {error && <div className="error-box">{error}</div>}
      {parent && (
        <>
          <MessageMenuProvider
            value={{
              scope: 'thread',
              onMarkUnread: (_m, lastReadAt) => {
                holdRead.current = true;
                setSince(lastReadAt);
              },
            }}
          >
            <MessageList
              resetKey={rootId}
              messages={timeline}
              hasMore={false}
              loadingOlder={false}
              onLoadOlder={() => {}}
              interactive={interactive}
              inThread
              editingId={editingId}
              setEditingId={setEditingId}
              onChange={update}
              onRemove={(id) => setReplies((l) => l.filter((x) => x.id !== id))}
              focusId={focusId}
              newDividerId={firstUnreadId(replies, since, me.userId)}
              header={
                <div className="thread-root">
                  <MessageItem message={parent} interactive={interactive} inThread onChange={update} onRemove={onClose} />
                  <div className="thread-count">
                    <span>
                      {replies.length} {replies.length === 1 ? 'reply' : 'replies'}
                    </span>
                  </div>
                </div>
              }
              footer={<EphemeralNotes channelId={channel.id} parentId={rootId} />}
            />
          </MessageMenuProvider>
          <TypingLine typingKey={`${channel.id}:${rootId}`} />
          <Composer
            channelId={channel.id}
            parentId={rootId}
            placeholder="Reply…"
            variant="thread"
            barExtra={alsoSendBox}
            autoFocus
            disabled={!canPost ? (channel.isArchived ? 'This channel is archived.' : 'Only admins can post here.') : null}
            onEditLast={() => {
              const mine = [...replies].reverse().find((r) => r.userId === me.userId);
              if (mine) setEditingId(mine.id);
            }}
            onSend={async (body, attachmentIds, meta) => {
              sendQueued(wid, me.userId, { channelId: channel.id, body, parentId: rootId, attachmentIds, alsoInChannel: alsoSend && canAlsoSend, meta }, (m) =>
                setReplies((l) => (m.parentId === rootId ? settlePending(l, m) : l)),
              );
              setAlsoSend(false);
              holdRead.current = false;
              setSince(null);
              setState((s) => (s ? { ...s, following: true, unreadCount: 0 } : s));
            }}
          />
        </>
      )}
    </aside>
  );
}
