import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { canShareInto, type Channel, type Message } from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { useWorkspace } from '../state/workspace';
import { Modal } from './Modal';
import { Avatar } from './Avatar';
import { QuoteCard } from './MessageRefs';
import { ChannelGlyph } from './shell/ChannelGlyph';

/** Share (forward) a message to a channel or DM, with an optional comment. */
export function ShareModal({ message, onClose }: { message: Message; onClose: () => void }) {
  const { wid, me, channels, channelLabel, memberMap } = useWorkspace();
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const [target, setTarget] = useState<string | null>(null);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [sent, setSent] = useState<Channel | null>(null);

  const options = useMemo(() => {
    const ql = q.trim().toLowerCase();
    return channels
      .filter((c) => canShareInto(me.role, c) && channelLabel(c).toLowerCase().includes(ql))
      .sort((a, b) => Number(b.kind === 'public' || b.kind === 'private') - Number(a.kind === 'public' || a.kind === 'private') || channelLabel(a).localeCompare(channelLabel(b)));
  }, [channels, q, me.role, channelLabel]);

  const isRoom = (c: Channel) => c.kind === 'public' || c.kind === 'private';
  const label = (c: Channel) => (isRoom(c) ? `#${c.name}` : channelLabel(c));

  async function share() {
    if (!target) return;
    setBusy(true);
    setErr(null);
    try {
      await api.shareMessage(wid, message.id, { channelId: target, comment: comment.trim() });
      setSent(channels.find((c) => c.id === target) ?? null);
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  // The preview is the message as you see it; viewers who can't see it get "unavailable".
  const preview = {
    id: message.id,
    channelId: message.channelId,
    channelName: channels.find((c) => c.id === message.channelId)?.name ?? '',
    channelKind: channels.find((c) => c.id === message.channelId)?.kind ?? 'public',
    userId: message.userId,
    parentId: message.parentId,
    body: message.body,
    attachmentCount: message.attachments.length,
    isShare: !!message.sharedMessageId,
    createdAt: message.createdAt,
    editedAt: message.editedAt,
  };

  if (sent) {
    return (
      <Modal title="Message shared" onClose={onClose}>
        <div className="form">
          <div className="ok-box" role="status">
            Shared to {label(sent)}.
          </div>
          <div className="form-actions">
            <button className="btn ghost" onClick={onClose}>
              Done
            </button>
            <button
              className="btn primary"
              autoFocus
              onClick={() => {
                onClose();
                nav(`/w/${wid}/c/${sent.id}`);
              }}
            >
              Open {isRoom(sent) ? `#${sent.name}` : 'conversation'}
            </button>
          </div>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title="Share message" onClose={onClose} wide>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          share();
        }}
      >
        <label>
          Share with
          <input autoFocus placeholder="Find a channel or conversation" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        <ul className="member-list selectable share-targets" role="radiogroup" aria-label="Destination">
          {options.map((c) => {
            const other = !isRoom(c) ? (c.memberIds ?? []).find((id) => id !== me.userId) ?? me.userId : null;
            return (
              <li key={c.id} className={target === c.id ? 'sel' : ''}>
                <label>
                  <input type="radio" name="share-target" checked={target === c.id} onChange={() => setTarget(c.id)} />
                  {other ? (
                    <Avatar name={memberMap.get(other)?.displayName ?? '?'} url={memberMap.get(other)?.avatarUrl} id={other} size={22} />
                  ) : (
                    <span className="sw-icon">
                      <ChannelGlyph channel={c} size={20} />
                    </span>
                  )}
                  <span className="grow">{isRoom(c) ? c.name : channelLabel(c)}</span>
                </label>
              </li>
            );
          })}
          {options.length === 0 && <li className="muted">No conversations match</li>}
        </ul>
        <label>
          Add a message <span className="hint">(optional)</span>
          <textarea rows={2} value={comment} onChange={(e) => setComment(e.target.value)} maxLength={40000} />
        </label>
        <QuoteCard r={preview} />
        <p className="hint">People who can't see the original will see “message unavailable”.</p>
        {err && <div className="error-box">{err}</div>}
        <div className="form-actions">
          <button type="button" className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={!target || busy}>
            Share
          </button>
        </div>
      </form>
    </Modal>
  );
}
