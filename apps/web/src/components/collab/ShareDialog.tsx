import { useMemo, useState } from 'react';
import { collabPath, type CollabKind, type CollabLevel, type CollabShare } from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { useWorkspace } from '../../state/workspace';
import { Modal } from '../Modal';
import { Avatar } from '../Avatar';
import { Icon } from '../ui/Icon';
import { useToast } from '../ui/Toast';
import { copyText } from '../MessageMenu';

/**
 * Who can open a standalone canvas or list: specific people, channels (their members) or the
 * whole workspace, each with "Can view" or "Can edit". Optionally post its card in a channel.
 */
export function ShareDialog({ kind, id, title, shares: initial, onClose, onSaved }: { kind: CollabKind; id: string; title: string; shares: CollabShare[]; onClose: () => void; onSaved: (s: CollabShare[]) => void }) {
  const { wid, members, channels, me, memberMap } = useWorkspace();
  const toast = useToast();
  const [shares, setShares] = useState<CollabShare[]>(initial);
  const [pick, setPick] = useState('');
  const [post, setPost] = useState(true);
  const [saving, setSaving] = useState(false);
  const rooms = channels.filter((c) => c.kind === 'public' || c.kind === 'private');
  const everyone = shares.find((s) => s.principalType === 'workspace');
  const options = useMemo(
    () => [
      ...rooms.filter((c) => !shares.some((s) => s.principalId === c.id)).map((c) => ({ value: `channel:${c.id}`, label: `#${c.name}` })),
      ...members.filter((m) => !m.deactivated && !m.isBot && m.userId !== me.userId && !shares.some((s) => s.principalId === m.userId)).map((m) => ({ value: `user:${m.userId}`, label: m.displayName })),
    ],
    [rooms, members, shares, me.userId],
  );
  const setLevel = (principalId: string, level: CollabLevel) => setShares((l) => l.map((s) => (s.principalId === principalId ? { ...s, level } : s)));
  const remove = (principalId: string) => setShares((l) => l.filter((s) => s.principalId !== principalId));
  const addedChannels = shares.filter((s) => s.principalType === 'channel' && !initial.some((i) => i.principalId === s.principalId));

  async function save() {
    setSaving(true);
    try {
      const r = kind === 'canvas' ? await api.setCanvasShares(wid, id, shares) : await api.setListShares(wid, id, shares);
      if (post) {
        const link = `${window.location.origin}${collabPath(wid, kind, id)}`;
        for (const s of addedChannels) await api.postMessage(wid, s.principalId, { body: link }).catch(() => {});
      }
      onSaved(r.shares);
      toast('Sharing updated', 'success');
      onClose();
    } catch (e) {
      toast(errMsg(e), 'error');
      setSaving(false);
    }
  }

  const label = (s: CollabShare) =>
    s.principalType === 'user'
      ? memberMap.get(s.principalId)?.displayName ?? 'Former member'
      : s.principalType === 'channel'
        ? `#${channels.find((c) => c.id === s.principalId)?.name ?? 'channel'}`
        : 'Everyone in the workspace';

  return (
    <Modal
      title={`Share “${title}”`}
      onClose={onClose}
      size="md"
      footer={
        <>
          <button
            type="button"
            className="btn ghost"
            onClick={() => copyText(`${window.location.origin}${collabPath(wid, kind, id)}`).then((ok) => toast(ok ? 'Link copied' : 'Could not copy', ok ? 'success' : 'error'))}
          >
            <Icon name="link" size={14} /> Copy link
          </button>
          <div className="grow" />
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn primary" disabled={saving} onClick={save}>
            Save
          </button>
        </>
      }
    >
      <div className="share-add">
        <span className="select grow">
          <select aria-label="Add people or channels" value={pick} onChange={(e) => setPick(e.target.value)}>
            <option value="">Add people or channels…</option>
            {options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </span>
        <button
          type="button"
          className="btn"
          disabled={!pick}
          onClick={() => {
            const [t, pid] = pick.split(':');
            setShares((l) => [...l, { principalType: t as 'user' | 'channel', principalId: pid, level: t === 'channel' ? 'view' : 'edit' }]);
            setPick('');
          }}
        >
          Add
        </button>
      </div>
      <ul className="share-list">
        <li>
          <Avatar id={me.userId} name={me.displayName} url={me.avatarUrl} size={28} />
          <span className="grow">{me.displayName} (you)</span>
          <span className="muted small">Owner</span>
        </li>
        {shares
          .filter((s) => s.principalType !== 'workspace')
          .map((s) => (
            <li key={s.principalId}>
              {s.principalType === 'user' ? (
                <Avatar id={s.principalId} name={label(s)} url={memberMap.get(s.principalId)?.avatarUrl} size={28} />
              ) : (
                <span className="share-glyph" aria-hidden>
                  <Icon name="hash" size={16} />
                </span>
              )}
              <span className="grow">
                {label(s)}
                {s.principalType === 'channel' && <span className="muted small"> · members (guests can only view)</span>}
              </span>
              <LevelSelect value={s.level} onChange={(l) => setLevel(s.principalId, l)} />
              <button type="button" className="icon-btn sm" aria-label={`Remove ${label(s)}`} onClick={() => remove(s.principalId)}>
                <Icon name="close" size={14} />
              </button>
            </li>
          ))}
      </ul>
      {me.role !== 'guest' && (
        <div className="setting-row">
          <div>
            <b>Everyone in the workspace</b>
            <div className="hint">All members (not guests) can find and open it.</div>
          </div>
          <div className="setting-control row">
            {everyone && <LevelSelect value={everyone.level} onChange={(l) => setLevel(wid, l)} />}
            <button
              type="button"
              role="switch"
              aria-checked={!!everyone}
              aria-label="Share with everyone in the workspace"
              className={`switch ${everyone ? 'on' : ''}`}
              onClick={() => (everyone ? remove(wid) : setShares((l) => [...l, { principalType: 'workspace', principalId: wid, level: 'view' }]))}
            >
              <span />
            </button>
          </div>
        </div>
      )}
      {addedChannels.length > 0 && (
        <label className="check-row">
          <input type="checkbox" checked={post} onChange={(e) => setPost(e.target.checked)} /> Post a link in {addedChannels.map(label).join(', ')}
        </label>
      )}
    </Modal>
  );
}

export function LevelSelect({ value, onChange }: { value: CollabLevel; onChange: (l: CollabLevel) => void }) {
  return (
    <span className="select sm">
      <select aria-label="Access" value={value} onChange={(e) => onChange(e.target.value as CollabLevel)}>
        <option value="view">Can view</option>
        <option value="edit">Can edit</option>
      </select>
    </span>
  );
}
