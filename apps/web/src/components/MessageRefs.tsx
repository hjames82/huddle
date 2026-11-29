import { Link } from 'react-router-dom';
import { permalinkPath, type Message, type MessageRef } from '@huddle/shared';
import { useWorkspace } from '../state/workspace';
import { fullLabel, relLabel } from '../lib/time';
import { Avatar } from './Avatar';
import { Body } from './Body';
import { Icon } from './ui/Icon';

/** "#general", "Ada, Lin" (a DM you're in), or "a direct message". */
export function useRefPlace() {
  const { channels, channelLabel } = useWorkspace();
  return (r: Pick<MessageRef, 'channelId' | 'channelKind' | 'channelName'>) => {
    if (r.channelKind === 'public' || r.channelKind === 'private') return r.channelName ? `#${r.channelName}` : 'a channel';
    const c = channels.find((x) => x.id === r.channelId);
    return c ? channelLabel(c) : 'a direct message';
  };
}

/** A quoted message: author, where and when, the text, and a link to it. */
export function QuoteCard({ r, compact }: { r: MessageRef; compact?: boolean }) {
  const { wid, memberMap } = useWorkspace();
  const place = useRefPlace();
  const author = memberMap.get(r.userId);
  const name = author?.displayName ?? 'Former member';
  const where = place(r);
  return (
    <div className={`quote ${compact ? 'compact' : ''}`} role="group" aria-label={`Message from ${name} in ${where}`}>
      <div className="quote-head">
        <Avatar name={name} url={author?.avatarUrl} id={r.userId} size={18} />
        <span className="quote-author">{name}</span>
        <span className="muted">
          {compact ? 'in ' : ''}
          {where}
          {r.parentId ? ' · thread' : ''} ·{' '}
          <time dateTime={r.createdAt} title={fullLabel(r.createdAt)}>
            {relLabel(r.createdAt)}
          </time>
        </span>
      </div>
      {r.body ? (
        <div className={`quote-body ${compact ? 'clamp' : ''}`}>
          <Body body={r.body} />
        </div>
      ) : null}
      {r.isShare && !r.body ? <div className="muted small">Shared a message</div> : null}
      {r.attachmentCount > 0 && (
        <div className="muted small quote-files">
          <Icon name="paperclip" size={13} /> {r.attachmentCount} {r.attachmentCount === 1 ? 'file' : 'files'}
        </div>
      )}
      <Link className="quote-link" to={permalinkPath(wid, r.channelId, r.id)}>
        View message
      </Link>
    </div>
  );
}

/** Shared original (or "unavailable") plus previews of pasted message links. */
export function MessageRefs({ m }: { m: Message }) {
  const unfurls = m.unfurls ?? [];
  if (!m.sharedMessageId && unfurls.length === 0) return null;
  return (
    <div className="msg-refs">
      {m.sharedMessageId &&
        (m.shared?.available ? (
          <QuoteCard r={m.shared.message} />
        ) : m.shared ? (
          <div className="quote unavailable">This message is unavailable. It was deleted, or it's in a conversation you can't see.</div>
        ) : (
          <div className="quote unavailable">Shared a message</div>
        ))}
      {unfurls.map((r) => (
        <QuoteCard key={r.id} r={r} compact />
      ))}
    </div>
  );
}

/** Context line on a thread reply that was also sent to the channel. */
export function ReplyContext({ m }: { m: Message }) {
  const { wid } = useWorkspace();
  if (!m.parentId || !m.alsoInChannel) return null;
  return (
    <div className="reply-context">
      <Icon name="threads" size={13} /> replied to a thread ·{' '}
      <Link to={`/w/${wid}/c/${m.channelId}?thread=${m.parentId}&focus=${m.id}`}>View thread</Link>
    </div>
  );
}
