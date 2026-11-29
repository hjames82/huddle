import { useCallback, useEffect, useRef, useState } from 'react';
import { canAlsoSendToChannel, canPostInChannel, firstUnreadId, mergeMessage, type Channel, type Message, type ThreadState } from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { useOnReconnect } from '../lib/useReconnect';
import { useWorkspace } from '../state/workspace';
import { useSocketEvent } from '../state/socket';
import { MessageItem } from './MessageItem';
import { MessageList } from './MessageList';
import { Composer } from './Composer';
import { TypingLine } from './TypingLine';
import { MessageMenuProvider } from './MessageMenu';
import { EphemeralNotes } from './CommandBits';

export function ThreadPanel({ channel, rootId, focusId, onClose }: { channel: Channel; rootId: string; focusId?: string | null; onClose: () => void }) {
  const { wid, me, channelLabel } = useWorkspace();
  const [parent, setParent] = useState<Message | null>(null);
  const [replies, setReplies] = useState<Message[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [state, setState] = useState<ThreadState | null>(null);
  /** Where you'd read up to when you opened the thread (for the "New" line). */
  const [since, setSince] = useState<string | null>(null);
  const [alsoSend, setAlsoSend] = useState(false);
  const holdRead = useRef(false);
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

  return (
    <aside className="thread-panel" aria-label="Thread">
      <div className="panel-head">
        <div>
          <h3>Thread</h3>
          <span className="muted">{isRoom ? `#${channel.name}` : channelLabel(channel)}</span>
        </div>
        <div className="panel-actions">
          {state && interactive && (
            <button
              className={`btn sm follow-btn ${state.following ? 'on' : ''}`}
              onClick={toggleFollow}
              aria-pressed={state.following}
              title={state.following ? 'Stop getting updates about this thread' : 'Get updates about new replies'}
            >
              {state.following ? 'Following' : 'Follow'}
            </button>
          )}
          <button className="icon-btn" onClick={onClose} aria-label="Close thread">
            ✕
          </button>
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
              messages={replies}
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
                    {replies.length} {replies.length === 1 ? 'reply' : 'replies'}
                  </div>
                </div>
              }
            />
          </MessageMenuProvider>
          <EphemeralNotes channelId={channel.id} parentId={rootId} />
          <TypingLine typingKey={`${channel.id}:${rootId}`} />
          <Composer
            channelId={channel.id}
            parentId={rootId}
            placeholder="Reply…"
            autoFocus
            disabled={!canPost ? (channel.isArchived ? 'This channel is archived.' : 'Only admins can post here.') : null}
            onEditLast={() => {
              const mine = [...replies].reverse().find((r) => r.userId === me.userId);
              if (mine) setEditingId(mine.id);
            }}
            onSend={async (body, attachmentIds) => {
              const r = await api.postReply(wid, channel.id, { body, parentId: rootId, attachmentIds, alsoInChannel: alsoSend && canAlsoSend });
              setReplies((l) => (l.some((x) => x.id === r.message.id) ? l : [...l, r.message]));
              setAlsoSend(false);
              holdRead.current = false;
              setSince(null);
              setState((s) => (s ? { ...s, following: true, unreadCount: 0 } : s));
            }}
          />
          {canPost && canAlsoSend && (
            <label className="also-send">
              <input type="checkbox" checked={alsoSend} onChange={(e) => setAlsoSend(e.target.checked)} />
              Also send to {isRoom ? `#${channel.name}` : 'the conversation'}
            </label>
          )}
        </>
      )}
    </aside>
  );
}
