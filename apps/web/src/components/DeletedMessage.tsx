import { DELETED_MESSAGE_TEXT, type Message } from '@huddle/shared';
import { agoLabel, fullLabel, timeLabel } from '../lib/time';
import { useWorkspace } from '../state/workspace';
import { Avatar } from './Avatar';
import { Icon } from './ui/Icon';

/**
 * harden (P0-9): a deleted message that still has replies. It keeps its place in the
 * conversation, says it was deleted, and still opens its thread.
 */
export function DeletedMessage({ message: m, onOpenThread, inThread }: { message: Message; onOpenThread?: (m: Message) => void; inThread?: boolean }) {
  const { memberMap } = useWorkspace();
  const replyIds = (m.replyUserIds ?? []).slice(0, 5);
  return (
    <div className="msg msg-deleted" data-id={m.id}>
      <div className="msg-row">
        <div className="msg-gutter">
          <span className="msg-deleted-icon" aria-hidden>
            <Icon name="trash" size={16} />
          </span>
        </div>
        <div className="msg-main">
          <div className="msg-body msg-deleted-text">
            {DELETED_MESSAGE_TEXT}{' '}
            <time className="msg-time" dateTime={m.createdAt} title={fullLabel(m.createdAt)}>
              {timeLabel(m.createdAt)}
            </time>
          </div>
          {!inThread && !!onOpenThread && m.replyCount > 0 && (
            <button type="button" className="thread-chip" onClick={() => onOpenThread(m)}>
              <span className="thread-chip-avatars" aria-hidden>
                {replyIds.map((id) => (
                  <Avatar key={id} name={memberMap.get(id)?.displayName ?? '?'} url={memberMap.get(id)?.avatarUrl} id={id} size={20} />
                ))}
              </span>
              <span className="thread-chip-count">
                {m.replyCount} {m.replyCount === 1 ? 'reply' : 'replies'}
              </span>
              {m.lastReplyAt && <span className="thread-chip-last">Last reply {agoLabel(m.lastReplyAt)}</span>}
              <span className="thread-chip-view">View thread</span>
              <Icon name="chevronRight" size={14} className="thread-chip-arrow" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
