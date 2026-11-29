import { useState } from 'react';
import { canDeleteMessage, canEditMessage, QUICK_REACTIONS, type Message } from '@huddle/shared';
import { api, errMsg, tokenStore } from '../lib/api';
import { decodeMentions } from '../lib/mentions';
import { formatSize, fullLabel, relLabel, timeLabel } from '../lib/time';
import { useWorkspace } from '../state/workspace';
import { usePeople } from '../state/people';
import { Avatar } from './Avatar';
import { Body } from './Body';
import { Composer } from './Composer';
import { MessageRefs, ReplyContext } from './MessageRefs';
import { MessageMenu } from './MessageMenu';
import { ReminderActions, RemindMenu } from './CommandBits';

interface Props {
  message: Message;
  compact?: boolean;
  /** Can the viewer interact (member of channel, not archived)? */
  interactive: boolean;
  inThread?: boolean;
  editing?: boolean;
  onEditingChange?: (editing: boolean) => void;
  onChange: (m: Message) => void;
  onRemove: (id: string) => void;
  onOpenThread?: (m: Message) => void;
  /** Shown above the message, e.g. in search results. */
  context?: string;
}

export function MessageItem({ message: m, compact, interactive, inThread, editing, onEditingChange, onChange, onRemove, onOpenThread, context }: Props) {
  const { wid, workspace, me, memberMap } = useWorkspace();
  const { groupMap, openProfile } = usePeople();
  const [picker, setPicker] = useState(false);
  const [localEditing, setLocalEditing] = useState(false);
  const isEditing = editing ?? localEditing;
  const setEditing = onEditingChange ?? setLocalEditing;
  const author = memberMap.get(m.userId);
  const s = workspace.settings;
  const f = s.features;
  const canEdit = interactive && canEditMessage(me.userId, m, s);
  const canDelete = interactive && canDeleteMessage(me.role, me.userId, m, s);
  const canPin = interactive && f.pins && me.role !== 'guest';
  const canReact = interactive && f.reactions;
  const canThread = f.threads && !inThread && !m.parentId && !!onOpenThread;
  const token = tokenStore.get();

  async function react(emoji: string) {
    setPicker(false);
    try {
      const r = await api.toggleReaction(wid, m.id, emoji);
      onChange({ ...m, reactions: r.reactions });
    } catch (e) {
      alert(errMsg(e));
    }
  }
  async function del() {
    if (!confirm('Delete this message? This cannot be undone.')) return;
    try {
      await api.deleteMessage(wid, m.id);
      onRemove(m.id);
    } catch (e) {
      alert(errMsg(e));
    }
  }
  async function pin() {
    try {
      await api.setPinned(wid, m.id, !m.pinned);
      onChange({ ...m, pinned: !m.pinned });
    } catch (e) {
      alert(errMsg(e));
    }
  }
  async function save() {
    try {
      await api.setSaved(wid, m.id, !m.saved);
      onChange({ ...m, saved: !m.saved });
    } catch (e) {
      alert(errMsg(e));
    }
  }

  return (
    <div className={`msg ${compact ? 'compact' : ''} ${m.pinned ? 'pinned' : ''} ${isEditing ? 'editing' : ''}`} data-id={m.id}>
      {context && <div className="msg-context">{context}</div>}
      <div className="msg-gutter">
        {compact ? (
          <span className="msg-time-hover" title={fullLabel(m.createdAt)}>
            {timeLabel(m.createdAt)}
          </span>
        ) : (
          <button type="button" className="avatar-btn" onClick={() => openProfile(m.userId)} aria-label={`View ${author?.displayName ?? 'this person'}'s profile`}>
            <Avatar name={author?.displayName ?? 'Unknown'} url={author?.avatarUrl} id={m.userId} />
          </button>
        )}
      </div>
      <div className="msg-main">
        {!inThread && <ReplyContext m={m} />}
        {!compact && (
          <div className="msg-head">
            <button type="button" className="msg-author" onClick={() => openProfile(m.userId)}>
              {author?.displayName ?? 'Former member'}
            </button>
            {author?.role === 'guest' && <span className="tag">guest</span>}
            {author?.isBot && <span className="tag">bot</span>}
            {author?.statusEmoji && <span title={author.statusText}>{author.statusEmoji}</span>}
            <span className="msg-time" title={fullLabel(m.createdAt)}>
              {timeLabel(m.createdAt)}
            </span>
            {m.pinned && <span className="tag pin">📌 pinned</span>}
          </div>
        )}
        {isEditing ? (
          <Composer
            channelId={m.channelId}
            placeholder="Edit message"
            autoFocus
            allowFiles={false}
            submitLabel="Save"
            initial={decodeMentions(m.body, memberMap, groupMap)}
            onCancel={() => setEditing(false)}
            onSend={async (body) => {
              const r = await api.editMessage(wid, m.id, body);
              onChange(r.message);
              setEditing(false);
            }}
          />
        ) : (
          m.body && (
            <div className="msg-body">
              <Body body={m.body} />
              {m.editedAt && (
                <span className="edited" title={fullLabel(m.editedAt)}>
                  {' '}
                  (edited)
                </span>
              )}
            </div>
          )
        )}
        {!isEditing && <MessageRefs m={m} />}
        {m.attachments.length > 0 && (
          <div className="attachments">
            {m.attachments.map((a) =>
              /^image\/(png|jpe?g|gif|webp)$/.test(a.mimeType) ? (
                <a key={a.id} href={api.fileUrl(a, token)} target="_blank" rel="noreferrer" className="att-image">
                  <img src={api.fileUrl(a, token)} alt={a.filename} loading="lazy" />
                </a>
              ) : (
                <a key={a.id} href={api.fileUrl(a, token)} target="_blank" rel="noreferrer" className="att-file">
                  <span className="att-icon">📄</span>
                  <span>
                    <span className="att-name">{a.filename}</span>
                    <span className="muted">{formatSize(a.size)}</span>
                  </span>
                </a>
              ),
            )}
          </div>
        )}
        {m.reactions.length > 0 && (
          <div className="reactions">
            {m.reactions.map((r) => {
              const mine = r.userIds.includes(me.userId);
              const names = r.userIds.map((u) => (u === me.userId ? 'You' : memberMap.get(u)?.displayName ?? 'Someone')).join(', ');
              return (
                <button key={r.emoji} className={`reaction ${mine ? 'mine' : ''}`} title={`${names} reacted with ${r.emoji}`} disabled={!canReact} onClick={() => react(r.emoji)}>
                  <span>{r.emoji}</span> <span>{r.userIds.length}</span>
                </button>
              );
            })}
          </div>
        )}
        {author?.isBot && <ReminderActions messageId={m.id} />}
        {canThread && m.replyCount > 0 && (
          <button className="thread-link" onClick={() => onOpenThread!(m)}>
            💬 {m.replyCount} {m.replyCount === 1 ? 'reply' : 'replies'}
            {m.lastReplyAt && <span className="muted"> · last {relLabel(m.lastReplyAt)}</span>}
          </button>
        )}
      </div>
      {!isEditing && (
        <div className="msg-actions" role="toolbar" aria-label="Message actions">
          {canReact &&
            QUICK_REACTIONS.slice(0, 3).map((e) => (
              <button key={e} className="icon-btn sm" title={`React ${e}`} onClick={() => react(e)}>
                {e}
              </button>
            ))}
          {canReact && (
            <span className="picker-wrap">
              <button className="icon-btn sm" title="More reactions" aria-label="More reactions" onClick={() => setPicker((p) => !p)}>
                ☺︎
              </button>
              {picker && (
                <div className="emoji-picker" onMouseLeave={() => setPicker(false)}>
                  {[...QUICK_REACTIONS, '🙏', '🔥', '💯', '🚀', '🤔', '😮', '😢', '👏'].map((e) => (
                    <button key={e} className="icon-btn" onClick={() => react(e)}>
                      {e}
                    </button>
                  ))}
                </div>
              )}
            </span>
          )}
          {canThread && (
            <button className="icon-btn sm" title="Reply in thread" aria-label="Reply in thread" onClick={() => onOpenThread!(m)}>
              💬
            </button>
          )}
          <RemindMenu message={m} />
          <button className="icon-btn sm" title={m.saved ? 'Remove from saved' : 'Save for later'} aria-label="Save for later" onClick={save}>
            {m.saved ? '★' : '☆'}
          </button>
          {canPin && (
            <button className="icon-btn sm" title={m.pinned ? 'Unpin' : 'Pin to channel'} aria-label="Pin" onClick={pin}>
              📌
            </button>
          )}
          <MessageMenu m={m} interactive={interactive} />
          {canEdit && (
            <button className="icon-btn sm" title="Edit" aria-label="Edit" onClick={() => setEditing(true)}>
              ✎
            </button>
          )}
          {canDelete && (
            <button className="icon-btn sm danger" title="Delete" aria-label="Delete" onClick={del}>
              🗑
            </button>
          )}
        </div>
      )}
    </div>
  );
}
