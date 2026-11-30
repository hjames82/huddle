import type { Message } from '@huddle/shared';
import { discardSend, retrySend } from '../../state/outbox';
import { Icon } from '../ui/Icon';

/** polish: "Sending…" / "Not sent · Retry · Delete" under an optimistic message. */
export function PendingStatus({ m }: { m: Message }) {
  if (!m.pending || !m.clientMsgId) return null;
  const id = m.clientMsgId;
  if (m.pending === 'sending')
    return (
      <div className="msg-pending" role="status">
        <Icon name="clock" size={12} /> Sending…
      </div>
    );
  return (
    <div className="msg-pending failed" role="alert">
      <Icon name="warning" size={13} />
      <span>
        Not sent{m.pendingError ? ` — ${m.pendingError}` : ''}.
      </span>
      <button type="button" className="link-btn" onClick={() => retrySend(id)}>
        Retry
      </button>
      <span aria-hidden>·</span>
      <button type="button" className="link-btn danger" onClick={() => discardSend(id)}>
        Delete
      </button>
    </div>
  );
}
