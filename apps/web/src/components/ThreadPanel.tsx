import { useEffect, useState } from 'react';
import { canPostInChannel, type Channel, type Message } from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { useWorkspace } from '../state/workspace';
import { useSocketEvent } from '../state/socket';
import { MessageItem } from './MessageItem';
import { MessageList } from './MessageList';
import { Composer } from './Composer';
import { TypingLine } from './TypingLine';
import { EphemeralNotes } from './CommandBits';

export function ThreadPanel({ channel, rootId, onClose }: { channel: Channel; rootId: string; onClose: () => void }) {
  const { wid, me } = useWorkspace();
  const [parent, setParent] = useState<Message | null>(null);
  const [replies, setReplies] = useState<Message[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);

  useEffect(() => {
    setParent(null);
    setReplies([]);
    setError(null);
    api
      .getThread(wid, rootId)
      .then((r) => {
        setParent(r.parent);
        setReplies(r.replies);
      })
      .catch((e) => setError(errMsg(e)));
  }, [wid, rootId]);

  useSocketEvent('message.created', ({ message }) => {
    if (message.parentId !== rootId) return;
    setReplies((l) => (l.some((x) => x.id === message.id) ? l : [...l, message]));
  });
  useSocketEvent('message.updated', ({ message }) => {
    if (message.id === rootId) setParent((p) => (p ? { ...message, saved: p.saved } : p));
    else if (message.parentId === rootId) setReplies((l) => l.map((x) => (x.id === message.id ? { ...message, saved: x.saved } : x)));
  });
  useSocketEvent('message.deleted', ({ messageId }) => {
    if (messageId === rootId) onClose();
    else setReplies((l) => l.filter((x) => x.id !== messageId));
  });
  useSocketEvent('reaction.updated', ({ messageId, reactions }) => {
    if (messageId === rootId) setParent((p) => (p ? { ...p, reactions } : p));
    else setReplies((l) => l.map((x) => (x.id === messageId ? { ...x, reactions } : x)));
  });

  const interactive = !!channel.isMember && !channel.isArchived;
  const canPost = canPostInChannel(me.role, channel);
  const update = (m: Message) => {
    if (m.id === rootId) setParent(m);
    else setReplies((l) => l.map((x) => (x.id === m.id ? m : x)));
  };

  return (
    <aside className="thread-panel" aria-label="Thread">
      <div className="panel-head">
        <div>
          <h3>Thread</h3>
          <span className="muted">{channel.kind === 'public' || channel.kind === 'private' ? `#${channel.name}` : 'Direct message'}</span>
        </div>
        <button className="icon-btn" onClick={onClose} aria-label="Close thread">
          ✕
        </button>
      </div>
      {error && <div className="error-box">{error}</div>}
      {parent && (
        <>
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
            header={
              <div className="thread-root">
                <MessageItem message={parent} interactive={interactive} inThread onChange={update} onRemove={onClose} />
                <div className="thread-count">
                  {replies.length} {replies.length === 1 ? 'reply' : 'replies'}
                </div>
              </div>
            }
          />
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
              const r = await api.postMessage(wid, channel.id, { body, parentId: rootId, attachmentIds });
              setReplies((l) => (l.some((x) => x.id === r.message.id) ? l : [...l, r.message]));
            }}
          />
        </>
      )}
    </aside>
  );
}
